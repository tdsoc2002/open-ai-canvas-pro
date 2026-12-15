package app

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"yingce/backend/internal/model"
)

func tencentVODKlingMuteOutput(config providerConfig) bool {
	name, _ := tencentVODAdditionalVideoModel(config.Model)
	return config.InterfaceType == string(model.ChannelInterfaceTencentVODVS) && name == "Kling" && !parseBool(config.VideoGenerateAudio, false)
}

func muteTencentVODKlingVideo(ctx context.Context, path string) error {
	ffmpeg, err := renderFfmpegBinary()
	if err != nil {
		return err
	}
	output, err := os.CreateTemp(filepath.Dir(path), "kling-silent-*.mp4")
	if err != nil {
		return err
	}
	defer os.Remove(output.Name())
	if err := output.Close(); err != nil {
		return err
	}
	// VOD can return an audible track even when AudioGeneration is Disabled.
	command := hideCommandWindow(exec.CommandContext(ctx, ffmpeg, "-nostdin", "-v", "error", "-y", "-protocol_whitelist", "file", "-i", path,
		"-map", "0:v:0", "-c:v", "copy", "-an", "-movflags", "+faststart", "-f", "mp4", output.Name()))
	if err := command.Run(); err != nil {
		return fmt.Errorf("清除 Kling 视频音轨失败：%w", err)
	}
	return os.Rename(output.Name(), path)
}
