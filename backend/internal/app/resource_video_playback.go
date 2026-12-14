package app

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

func (s *Service) EnsureResourceVideoPlayback(ctx context.Context, userID, id string) (*ResourceAccess, error) {
	source, err := s.videoPosterSource(userID, id)
	if err != nil {
		return nil, err
	}
	if err := validateVideoPosterSource(userID, source); err != nil {
		return nil, err
	}
	if source.PlaybackStatus == model.PlaybackStatusReady && source.PlaybackObjectKey != "" {
		return s.resolveResourceAccess(source, ResourceAccessOptions{Purpose: assets.PurposeDisplay, Variant: assets.VariantPlayback})
	}
	ready := s.videoPlaybackRequests.DoChan(source.ID, func() (any, error) {
		if err := s.prepareResourceVideoPlayback(context.WithoutCancel(ctx), source); err != nil {
			return nil, err
		}
		return s.resolveResourceAccess(source, ResourceAccessOptions{Purpose: assets.PurposeDisplay, Variant: assets.VariantPlayback})
	})
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case result := <-ready:
		if result.Err != nil {
			return nil, result.Err
		}
		return result.Val.(*ResourceAccess), nil
	}
}

func (s *Service) prepareResourceVideoPlayback(ctx context.Context, source *model.Resource) error {
	if source.Size <= 0 || source.Size > maxVideoPosterSourceBytes {
		return BadAuthRequest("视频文件大小超出播放副本处理范围")
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	select {
	case mediaPreviewSlots <- struct{}{}:
		defer func() { <-mediaPreviewSlots }()
	case <-ctx.Done():
		return WrapAppError(http.StatusServiceUnavailable, "视频转码繁忙，请稍后重试", ctx.Err())
	}
	dir, err := os.MkdirTemp("", "yingce-video-playback-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	staged := s.resourceObjectPath(source.ObjectKey)
	if source.Provider != "local" {
		staged = filepath.Join(dir, "source")
		if err := s.stagePosterSource(ctx, source.UserID, source, staged); err != nil {
			return err
		}
	}
	output := filepath.Join(dir, "playback.mp4")
	bin, err := renderFfmpegBinary()
	if err != nil {
		return err
	}
	filter := "scale='min(iw,if(gte(iw,ih),1920,1080))':'min(ih,if(gte(iw,ih),1080,1920))':force_original_aspect_ratio=decrease:force_divisible_by=2"
	cmd := hideCommandWindow(exec.CommandContext(ctx, bin, "-hide_banner", "-loglevel", "error", "-nostdin",
		"-max_alloc", "67108864", "-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,avi,mpeg,mpegts,flv,ogg,asf",
		"-threads", "1", "-i", staged, "-map", "0:v:0", "-map", "0:a:0?",
		"-vf", filter, "-fpsmax", "30", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.1",
		"-maxrate", "12M", "-bufsize", "24M", "-threads", "2", "-preset", "veryfast", "-c:a", "aac", "-movflags", "+faststart", output))
	if err := cmd.Run(); err != nil {
		return WrapAppError(http.StatusUnprocessableEntity, "无法生成浏览器兼容的播放副本", err)
	}
	file, err := os.Open(output)
	if err != nil {
		return err
	}
	defer file.Close()
	key := source.ObjectKey + ".playback-v1.mp4"
	if source.Provider == "local" {
		key = source.ID + ".mp4"
		err = replaceLocalOriginal(filepath.Join(s.dataDir, playbackDirName, key), file)
	} else {
		setting, settingErr := s.ossSettingForResourceRetry(source.UserID, source)
		if settingErr != nil {
			return settingErr
		}
		info, statErr := file.Stat()
		if statErr != nil {
			return statErr
		}
		_, err = putOSSObjectContext(ctx, s.storageSettingWithRuntimePolicy(setting), key, "video/mp4", info.Size(), file)
	}
	if err != nil {
		return err
	}
	saved, err := s.repo.SaveResourcePlayback(source, key)
	if err != nil {
		return err
	}
	if !saved {
		return WrapAppError(http.StatusConflict, "视频存储位置已变化，请重试播放", errors.New("resource changed during playback preparation"))
	}
	source.PlaybackStatus, source.PlaybackObjectKey = model.PlaybackStatusReady, key
	return nil
}
