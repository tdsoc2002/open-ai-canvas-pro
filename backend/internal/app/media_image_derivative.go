package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"os"
	"os/exec"
	"time"

	"yingce/backend/internal/model"
)

// 大图只在受限的外部进程中解码。归档校验、缩略图及模型输入共享解码槽位。
var largeImageDecodeSlot = make(chan struct{}, 1)

func acquireImageDecoder(ctx context.Context, path string) (context.Context, func(), error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, nil, err
	}
	select {
	case largeImageDecodeSlot <- struct{}{}:
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	}
	budget := min(10*time.Minute, mediaDownloadStallTimeout+time.Duration(info.Size()>>20)*time.Second)
	work, cancel := context.WithTimeout(ctx, budget)
	return work, func() {
		cancel()
		<-largeImageDecodeSlot
	}, nil
}

const imageInputFormats = "png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,gif,gif_pipe,mov,tiff_pipe"

func imageDecoderArgs(path string) []string {
	// 单帧最多 16384 × 16384，禁止通过图片容器打开清单或网络资源。
	return []string{"-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
		"-format_whitelist", imageInputFormats,
		"-threads", "1", "-max_alloc", "805306368", "-max_pixels", "268435456", "-i", path,
		"-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1"}
}

// 小图保留原字节。大图落盘后只把等比缩小的 PNG 读回 Go，原始尺寸供缩略图回填。
func (s *Service) imageProcessingSource(ctx context.Context, resource *model.Resource, body io.ReadCloser, edge int) (textModelImage, image.Config, error) {
	var meta image.Config
	var data []byte
	if resource.Size <= resourceThumbnailSourceBytes {
		var err error
		data, err = io.ReadAll(io.LimitReader(body, resourceThumbnailSourceBytes+1))
		if err != nil {
			return textModelImage{}, meta, err
		}
		if len(data) == 0 || len(data) > resourceThumbnailSourceBytes {
			return textModelImage{}, meta, errors.New("图片数据长度异常")
		}
		meta, _, err = image.DecodeConfig(bytes.NewReader(data))
		if resource.MimeType != "image/gif" && resource.MimeType != "image/avif" && resource.MimeType != "image/bmp" && (err != nil || meta.Height > 0 && meta.Width <= resourceThumbnailSourcePixels/meta.Height) {
			return textModelImage{Data: data, MIME: resource.MimeType, Width: resource.Width, Height: resource.Height}, meta, nil
		}
	}
	file, err := s.newMediaTemp(0)
	if err != nil {
		return textModelImage{}, meta, err
	}
	defer os.Remove(file.Name())
	if data != nil {
		_, writeErr := file.Write(data)
		err = errors.Join(writeErr, file.Close())
	} else {
		err = s.writeMediaSource(ctx, file, body, resource.Size, resource.Size)
	}
	if err != nil {
		return textModelImage{}, meta, err
	}
	work, release, err := acquireImageDecoder(ctx, file.Name())
	if err != nil {
		return textModelImage{}, meta, err
	}
	defer release()
	if meta.Width == 0 || meta.Height == 0 {
		info, err := probeMediaFileWithFormats(work, file.Name(), imageInputFormats)
		if err != nil {
			return textModelImage{}, meta, err
		}
		meta.Width, meta.Height = info.Width, info.Height
	}
	if meta.Width <= 0 || meta.Height <= 0 || meta.Width > mediaProbeMaxDimension || meta.Height > mediaProbeMaxDimension {
		return textModelImage{}, meta, errInvalidArchivedImage
	}
	bin, err := renderFfmpegBinary()
	if err != nil {
		return textModelImage{}, meta, err
	}
	scale := fmt.Sprintf("scale='min(iw,%d)':'min(ih,%d)':force_original_aspect_ratio=decrease", edge, edge)
	args := append(imageDecoderArgs(file.Name()), "-vf", scale, "-threads", "1", "-pix_fmt", "rgba", "-c:v", "png", "-f", "image2pipe", "pipe:1")
	png, err := hideCommandWindow(exec.CommandContext(work, bin, args...)).Output()
	if err != nil {
		return textModelImage{}, meta, err
	}
	out, _, err := image.DecodeConfig(bytes.NewReader(png))
	if err != nil {
		return textModelImage{}, meta, err
	}
	return textModelImage{Data: png, MIME: "image/png", Width: out.Width, Height: out.Height, Compressed: true}, meta, nil
}

func (s *Service) modelImageSource(ctx context.Context, resource *model.Resource, body io.ReadCloser, limit int64) (textModelImage, error) {
	input, _, err := s.imageProcessingSource(ctx, resource, body, textModelImageMaxEdge)
	if err != nil {
		return textModelImage{}, err
	}
	if limit > 0 && int64(len(input.Data)) > limit {
		input = compressImageForTextModel(input.Data, input.MIME, limit)
		if int64(len(input.Data)) > limit {
			return textModelImage{}, errors.New("参考图片文件超过当前模型大小限制")
		}
	}
	return input, nil
}
