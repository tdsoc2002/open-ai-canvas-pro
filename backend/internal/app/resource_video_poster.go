package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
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
	maxVideoPosterSourceBytes int64 = 256 << 20
	smallVideoPosterEdge            = 400
	hdVideoPosterEdge               = 1280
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
	if source.Size <= 0 || source.Size > maxVideoPosterSourceBytes {
		return nil, BadAuthRequest("视频文件大小超出自动封面处理范围")
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	select {
	case mediaPreviewSlots <- struct{}{}:
		defer func() { <-mediaPreviewSlots }()
	case <-ctx.Done():
		return nil, WrapAppError(http.StatusServiceUnavailable, "视频封面处理繁忙，请稍后重试", ctx.Err())
	}
	dir, err := os.MkdirTemp("", "yingce-video-poster-")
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
		if info.Size() <= 0 || info.Size() > maxVideoPosterSourceBytes {
			return nil, BadAuthRequest("视频文件大小超出自动封面处理范围")
		}
	}
	if inputPath == "" {
		inputPath = filepath.Join(dir, "source")
		if err := s.stagePosterSource(ctx, userID, source, inputPath); err != nil {
			return nil, err
		}
	}
	if err := renderResourceVideoPoster(ctx, inputPath, outputPath, edge); err != nil {
		return nil, WrapAppError(http.StatusUnprocessableEntity, "无法从原视频提取首帧", err)
	}
	return os.ReadFile(outputPath)
}

func (s *Service) stagePosterSource(ctx context.Context, userID string, source *model.Resource, inputPath string) error {
	input, err := os.Create(inputPath)
	if err != nil {
		return err
	}
	stream, err := s.openResourceRange(userID, source, "")
	if err != nil {
		_ = input.Close()
		return WrapAppError(http.StatusBadGateway, "读取原视频失败", err)
	}
	stop := context.AfterFunc(ctx, func() { _ = stream.Body.Close() })
	size, copyErr := io.Copy(input, io.LimitReader(stream.Body, maxVideoPosterSourceBytes+1))
	stop()
	_ = stream.Body.Close()
	if err := errors.Join(copyErr, input.Close(), ctx.Err()); err != nil {
		return WrapAppError(http.StatusBadGateway, "读取原视频失败", err)
	}
	if size <= 0 || size > maxVideoPosterSourceBytes {
		return BadAuthRequest("视频文件大小超出自动封面处理范围")
	}
	return nil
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
	return exec.CommandContext(ctx, bin, "-hide_banner", "-loglevel", "error", "-nostdin",
		"-max_alloc", "67108864", "-protocol_whitelist", "file",
		"-format_whitelist", "mov,matroska,avi,mpeg,mpegts,flv,ogg,asf", "-threads", "1", "-i", input,
		"-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", scale,
		"-threads", "1", "-q:v", "3", "-update", "1", output).Run()
}
