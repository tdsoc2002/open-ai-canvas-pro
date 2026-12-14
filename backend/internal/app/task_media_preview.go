package app

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"os/exec"
	"strconv"
	"time"

	"yingce/backend/internal/model"
)

type taskVideoPreview struct {
	Content    string `json:"content"`
	StorageKey string `json:"storageKey"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	Bytes      int64  `json:"bytes"`
	MimeType   string `json:"mimeType"`
}

func videoPreviewMetadata(poster *model.Resource) *taskVideoPreview {
	return &taskVideoPreview{
		Content: workspaceResourceFileURL(poster.UserID, poster.ID), StorageKey: "resource:" + poster.ID,
		Width: poster.Width, Height: poster.Height, Bytes: poster.Size, MimeType: poster.MimeType,
	}
}

// 只处理已经校验、即将清理的暂存原件。预览不可用不改变原件归档和计费结果。
func (s *Service) prepareTaskMediaPreview(ctx context.Context, task *model.Task, item *mediaCheckpointItem, resource *model.Resource, path string) {
	if resource.Kind != "video" && resource.Kind != "audio" {
		return
	}
	work, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var err error
	if resource.Kind == "video" {
		var poster *model.Resource
		poster, err = s.ensureVideoPoster(work, task.UserID, resource, path)
		if err == nil {
			item.VideoPreview = videoPreviewMetadata(poster)
		}
	} else if resource.DurationMs > 0 {
		select {
		case mediaPreviewSlots <- struct{}{}:
			defer func() { <-mediaPreviewSlots }()
			item.Waveform, err = taskAudioWaveform(work, path, resource.DurationMs)
		case <-work.Done():
			err = work.Err()
		}
	}
	if err != nil {
		_ = s.log(task.UserID, task.ID, "warn", "原件已保存，媒体预览未生成，画布将按需补齐", fmt.Sprintf("%s: %T", resource.Kind, err))
	}
}

// 与画布的 v2 波形使用相同的 64 段峰值/RMS 归一化。以固定缓冲区读取双声道，
// 长音频也不在服务进程保留整段 PCM，反相声道不会互相抵消。
func taskAudioWaveform(ctx context.Context, path string, durationMs int64) ([]float64, error) {
	bin, err := renderFfmpegBinary()
	if err != nil {
		return nil, err
	}
	const sampleRate = 24000
	cmd := hideCommandWindow(exec.CommandContext(ctx, bin, "-nostdin", "-v", "error", "-xerror",
		"-max_alloc", "67108864", "-protocol_whitelist", "file", "-format_whitelist", "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff,amr,ac3,caf",
		"-threads", "1", "-i", path, "-map", "0:a:0", "-ac", "2", "-ar", strconv.Itoa(sampleRate), "-f", "s16le", "pipe:1"))
	pcm, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	const bars = 64
	var peak, squares, count [bars]float64
	var buf [8192]byte
	var frames int64
	block := max(1, durationMs*(sampleRate/1000)/bars)
	step := max(1, block/2000)
	for {
		n, readErr := io.ReadFull(pcm, buf[:])
		for i := 0; i+4 <= n; i += 4 {
			index := min(frames/block, bars-1)
			sample := frames%block%step == 0
			frames++
			if !sample {
				continue
			}
			left := int16(binary.LittleEndian.Uint16(buf[i:]))
			right := int16(binary.LittleEndian.Uint16(buf[i+2:]))
			v := (math.Abs(float64(left)) + math.Abs(float64(right))) / 65536
			peak[index] = max(peak[index], v)
			squares[index] += v * v
			count[index]++
		}
		if readErr != nil {
			if !errors.Is(readErr, io.EOF) && !errors.Is(readErr, io.ErrUnexpectedEOF) {
				err = readErr
			}
			break
		}
	}
	if err := errors.Join(err, cmd.Wait()); err != nil {
		return nil, err
	}
	if frames == 0 {
		return nil, errors.New("音频没有有效采样")
	}
	maxPeak := 0.0001
	for i := range peak {
		peak[i] = 0.35*peak[i] + 0.65*math.Sqrt(squares[i]/max(1, count[i]))
		maxPeak = max(maxPeak, peak[i])
	}
	waveform := make([]float64, bars)
	for i, value := range peak {
		if scaled := math.Pow(value/maxPeak, 1.8); scaled >= 0.015 {
			waveform[i] = math.Round((0.05+0.95*scaled)*1000) / 1000
		}
	}
	return waveform, nil
}
