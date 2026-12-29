package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

const (
	smallVideoPosterEdge = 400
	hdVideoPosterEdge    = 1280
)

var mediaPreviewSlots = make(chan struct{}, 2)

func videoPosterIdentity(id string) string {
	return "derived:video-poster:v1:" + id
}

func (s *Service) videoPosterSource(userID, id string) (*model.Resource, error) {
	source, err := s.repo.ResourceForUser(userID, id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("视频资源不存在或不可访问")
	}
	if err != nil {
		return nil, err
	}
	return source, nil
}

func validateVideoPosterSource(userID string, source *model.Resource) error {
	if source.UserID != userID || source.Status != model.ResourceStatusReady || source.Kind != "video" || !strings.HasPrefix(source.MimeType, "video/") {
		return BadAuthRequest("只能为就绪的视频资源生成封面")
	}
	return nil
}

// 高清首帧只用于放大查看，不创建额外的用户资源或改变归档小图。
func (s *Service) ResourceHDVideoPoster(ctx context.Context, userID, id string) ([]byte, error) {
	source, err := s.videoPosterSource(userID, id)
	if err != nil {
		return nil, err
	}
	if err := validateVideoPosterSource(userID, source); err != nil {
		return nil, err
	}
	result := s.videoPosterRequests.DoChan("hd:"+source.ID, func() (any, error) {
		return s.videoPosterJPEG(ctx, userID, source, "", hdVideoPosterEdge)
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case outcome := <-result:
		if outcome.Err != nil {
			return nil, outcome.Err
		}
		return outcome.Val.([]byte), nil
	}
}

func (s *Service) EnsureResourceVideoPoster(ctx context.Context, userID, id string) (*model.Resource, error) {
	source, err := s.videoPosterSource(userID, id)
	if err != nil {
		return nil, err
	}
	return s.ensureVideoPoster(ctx, userID, source, "")
}

func (s *Service) ensureVideoPoster(ctx context.Context, userID string, source *model.Resource, stagedPath string) (*model.Resource, error) {
	if err := validateVideoPosterSource(userID, source); err != nil {
		return nil, err
	}
	identity := videoPosterIdentity(source.ID)
	result := s.videoPosterRequests.DoChan(source.ID, func() (any, error) {
		existing, err := s.resourceForUploadKey(userID, normalizedResourceUploadKey([]string{identity}))
		if err != nil {
			return nil, err
		}
		if existing != nil && existing.Status == model.ResourceStatusReady {
			if existing.Kind != "image" || existing.MimeType != "image/jpeg" {
				return nil, NewAppError(http.StatusConflict, "已有的封面资源格式不正确")
			}
			return existing, nil
		}
		if existing != nil && existing.Status == model.ResourceStatusPending {
			return nil, resourceUploadInProgress()
		}
		// 按需补图可在标签页离开后完成，归档抽帧则必须遵守暂存原件的生命周期。
		parent := ctx
		if stagedPath == "" {
			parent = context.WithoutCancel(ctx)
		}
		data, err := s.videoPosterJPEG(parent, userID, source, stagedPath, smallVideoPosterEdge)
		if err != nil {
			return nil, err
		}
		config, err := jpeg.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return nil, err
		}
		return s.UploadResourceFile(userID, "video-poster.jpg", int64(len(data)), "image", config.Width, config.Height, 0, bytes.NewReader(data), identity)
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case outcome := <-result:
		if outcome.Err != nil {
			return nil, outcome.Err
		}
		return outcome.Val.(*model.Resource), nil
	}
}

func (s *Service) videoPosterJPEG(ctx context.Context, userID string, source *model.Resource, stagedPath string, edge int) ([]byte, error) {
	if source.Size <= 0 {
		return nil, BadAuthRequest("视频文件为空")
	}
	release, err := acquireMediaPreviewSlot(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	dir, err := s.videoWorkDir()
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	inputPath, outputPath := stagedPath, filepath.Join(dir, "poster.jpg")
	if inputPath == "" && source.Provider == "local" {
		// 本地原件可直接定位首帧，避免为一次放大复制整段视频。
		inputPath = s.resourceObjectPath(source.ObjectKey)
		info, err := os.Stat(inputPath)
		if err != nil {
			return nil, WrapAppError(http.StatusBadGateway, "读取原视频失败", err)
		}
		if info.Size() != source.Size {
			return nil, BadAuthRequest("原视频长度与资源记录不符")
		}
	}
	if inputPath == "" {
		inputPath = filepath.Join(dir, "source")
		// faststart 视频通常只需头部。容器索引位于尾部时再读取完整原件。
		if source.Size > mediaProbeRemoteHeadBytes {
			if err := s.stageVideoSource(ctx, userID, source, inputPath, mediaProbeRemoteHeadBytes); err != nil {
				return nil, err
			}
			err := renderResourceVideoPoster(ctx, inputPath, outputPath, edge)
			if err == nil {
				return os.ReadFile(outputPath)
			}
			var decodeErr *exec.ExitError
			if !errors.As(err, &decodeErr) {
				return nil, err
			}
		}
		if err := s.stageVideoSource(ctx, userID, source, inputPath, source.Size); err != nil {
			return nil, err
		}
	}
	if err := renderResourceVideoPoster(ctx, inputPath, outputPath, edge); err != nil {
		return nil, WrapAppError(http.StatusUnprocessableEntity, "无法从原视频提取首帧", err)
	}
	return os.ReadFile(outputPath)
}

func acquireMediaPreviewSlot(ctx context.Context) (func(), error) {
	wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	select {
	case mediaPreviewSlots <- struct{}{}:
		return func() { <-mediaPreviewSlots }, nil
	case <-wait.Done():
		return nil, WrapAppError(http.StatusServiceUnavailable, "媒体预览处理繁忙，请稍后重试", wait.Err())
	}
}

func (s *Service) videoWorkDir() (string, error) {
	root, err := s.prepareMediaStaging()
	if err != nil {
		return "", err
	}
	return os.MkdirTemp(root, "video-preview-")
}

func (s *Service) stageVideoSource(ctx context.Context, userID string, source *model.Resource, path string, limit int64) error {
	byteRange := ""
	if limit < source.Size {
		byteRange = fmt.Sprintf("bytes=0-%d", limit-1)
	}
	stream, err := s.openResourceRange(userID, source, byteRange)
	if err != nil {
		return WrapAppError(http.StatusBadGateway, "读取原视频失败", err)
	}
	defer stream.Body.Close()
	if stream.StatusCode == http.StatusPartialContent && stream.ContentRange != fmt.Sprintf("bytes 0-%d/%d", limit-1, source.Size) {
		return errors.New("视频分段与原件不符")
	}
	input, err := os.Create(path)
	if err != nil {
		return err
	}
	return s.writeMediaSource(ctx, input, stream.Body, source.Size, limit)
}

func renderResourceVideoPoster(ctx context.Context, input, output string, edge int) error {
	bin, err := renderFfmpegBinary()
	if err != nil {
		return err
	}
	scale := fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease", edge, edge)
	if edge == hdVideoPosterEdge {
		scale = fmt.Sprintf("scale='min(iw,%d)':'min(ih,%d)':force_original_aspect_ratio=decrease", edge, edge)
	}
	// Media bytes have been authorized and staged locally. Do not let an
	// uploaded playlist or external data reference open a network connection.
	return runVideoWithProgress(ctx, bin, "-y", "-xerror",
		"-max_alloc", "67108864", "-protocol_whitelist", "file",
		"-format_whitelist", "mov,matroska,avi,mpeg,mpegts,flv,ogg,asf", "-threads", "1", "-i", input,
		"-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", scale,
		"-threads", "1", "-q:v", "3", "-update", "1", output)
}
