package app

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
)

// Metadata 仅供鉴权、计费和日志解析。发送时始终从原始字节读取，绝不发送替换后的占位符。
type RelayMediaBody struct {
	Metadata []byte
	Size     int64
	file     *os.File
	release  func()
	Context  context.Context
}

func (p *RelayMediaBody) Close() {
	if p.file != nil {
		_ = p.file.Close()
		_ = os.Remove(p.file.Name())
	}
	if p.release != nil {
		p.release()
	}
}

func (p *RelayMediaBody) Reader() io.Reader {
	if p.file == nil {
		return bytes.NewReader(p.Metadata)
	}
	return io.NewSectionReader(p.file, 0, p.Size)
}

func (p *RelayMediaBody) Attach(req *http.Request) {
	if p.file == nil {
		return
	}
	req.ContentLength = p.Size
	req.Body = io.NopCloser(p.Reader())
	req.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(p.Reader()), nil }
}

func relayMediaDigest(write func(io.Writer) error) ([]byte, error) {
	h := sha256.New()
	if err := write(h); err != nil {
		return nil, err
	}
	return h.Sum(nil), nil
}

// 音频事件常把原件切成数千个小字符串，不能把每帧的媒体数据累加到文本预算。
func (s *Service) RelayEventMetadata(payload []byte, limit int64) ([]byte, error) {
	meta, err := scanMediaJSON(bufio.NewReader(bytes.NewReader(payload)), nil, limit, 256, relayMediaDigest)
	if err != nil {
		return nil, err
	}
	if !json.Valid(meta) {
		return nil, errors.New("中转事件 JSON 格式错误")
	}
	return meta, nil
}

// 小请求沿用内存路径。大请求先验证全部元数据再连接上游，避免只发送半个付费请求。
func (s *Service) ReadRelayMedia(ctx context.Context, src io.Reader, contentType string, limit int64, imageOwner string) (*RelayMediaBody, error) {
	p := &RelayMediaBody{Context: ctx}
	prefix, err := io.ReadAll(io.LimitReader(src, min(limit, 64<<10)+1))
	if err != nil {
		return nil, err
	}
	p.Size = int64(len(prefix))
	if p.Size <= min(limit, 64<<10) {
		p.Metadata = prefix
		return p, nil
	}
	if s == nil {
		p.file, err = os.CreateTemp("", "relay-*")
	} else {
		p.file, err = s.newMediaTemp(0)
	}
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			p.Close()
		}
	}()
	dst := &mediaBudgetWriter{dst: p.file, remaining: math.MaxInt64, svc: s}
	raw := io.TeeReader(io.MultiReader(bytes.NewReader(prefix), src), dst)
	kind, params, _ := mime.ParseMediaType(contentType)
	if kind == "multipart/form-data" {
		var mediaBytes int64
		p.Metadata, err = relayMultipartMetadata(raw, params["boundary"], limit, &mediaBytes)
		if err == nil {
			// multipart.Reader 可能在最后的边界停止，保留原始尾部并计入非媒体预算。
			_, err = io.Copy(io.Discard, io.LimitReader(raw, limit+1))
			if err == nil && math.MaxInt64-dst.remaining-mediaBytes > limit {
				err = &http.MaxBytesError{Limit: limit}
			}
		}
	} else {
		// 图片按量结算可能需要从原图测量实际尺寸。临时引用只在当前请求内有效。
		stage := relayMediaDigest
		if imageOwner != "" {
			p.Context, p.release = s.withProviderMedia(ctx, imageOwner, "image", 0)
			stage = p.Context.Value(providerMediaKey{}).(*providerMediaFiles).stage
		}
		p.Metadata, err = scanMediaJSON(bufio.NewReaderSize(raw, 64<<10), nil, limit, 32<<10, stage)
		if err == nil && !json.Valid(p.Metadata) {
			err = errors.New("中转 JSON 格式错误")
		}
	}
	if err != nil {
		return nil, err
	}
	p.Size = math.MaxInt64 - dst.remaining
	return p, nil
}

func relayMultipartMetadata(src io.Reader, boundary string, limit int64, mediaBytes *int64) ([]byte, error) {
	var out bytes.Buffer
	w := multipart.NewWriter(&out)
	if err := w.SetBoundary(boundary); err != nil {
		return nil, err
	}
	r := multipart.NewReader(src, boundary)
	for {
		part, err := r.NextRawPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		field, err := w.CreatePart(part.Header)
		if err != nil {
			return nil, err
		}
		name := part.FormName()
		kind, _, _ := mime.ParseMediaType(part.Header.Get("Content-Type"))
		if part.FileName() != "" && (name == "image" || name == "image[]" || name == "mask" || name == "input_reference") &&
			(strings.HasPrefix(kind, "image/") || strings.HasPrefix(kind, "video/") || strings.HasPrefix(kind, "audio/")) {
			var n int64
			n, err = io.Copy(io.Discard, part)
			*mediaBytes += n
		} else {
			_, err = io.Copy(field, io.LimitReader(part, limit-int64(out.Len())+1))
		}
		if err != nil {
			return nil, err
		}
		if int64(out.Len()) > limit {
			return nil, &http.MaxBytesError{Limit: limit}
		}
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	if int64(out.Len()) > limit {
		return nil, &http.MaxBytesError{Limit: limit}
	}
	return out.Bytes(), nil
}
