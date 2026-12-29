package app

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

type providerMediaKey struct{}
type streamedAudioKey struct{}

type providerStagedFile struct {
	name   string
	header []byte
	size   int64
}

// 适配器只接触当前任务的随机引用。上游字符串不能直接指定磁盘路径。
type providerMediaFiles struct {
	svc         *Service
	owner, mode string
	replacement int64
	mu          sync.Mutex
	files       map[string]providerStagedFile
	inputs      map[string]*model.Resource
}

func (s *Service) withProviderMedia(ctx context.Context, owner, mode string, replacement int64) (context.Context, func()) {
	if ctx.Value(providerMediaKey{}) != nil {
		return ctx, func() {}
	}
	m := &providerMediaFiles{svc: s, owner: owner, mode: mode, replacement: replacement, files: make(map[string]providerStagedFile)}
	return context.WithValue(ctx, providerMediaKey{}, m), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, file := range m.files {
			_ = os.Remove(s.mediaTempPath(file.name))
		}
	}
}

func (m *providerMediaFiles) limit() (int64, error) {
	m.mu.Lock()
	var staged int64
	count := len(m.files)
	for _, file := range m.files {
		staged += file.size
	}
	m.mu.Unlock()
	if count >= mediaCheckpointItemLimit(m.mode) {
		return 0, errors.New("生成结果数量超过恢复限制")
	}
	limit, err := m.svc.mediaDownloadLimit(m.owner, m.replacement, staged)
	if err != nil {
		return 0, err
	}
	if staged >= limit {
		return 0, StorageCapacityExceeded("生成文件超过剩余容量")
	}
	return limit - staged, nil
}

func (m *providerMediaFiles) register(file *os.File) ([]byte, error) {
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if info.Size() == 0 {
		return nil, errProtocolResultNotReady
	}
	header := make([]byte, min(info.Size(), 512))
	if _, err := file.ReadAt(header, 0); err != nil {
		return nil, err
	}
	if err := file.Sync(); err != nil {
		return nil, err
	}
	if err := file.Close(); err != nil {
		return nil, err
	}
	if err := syncProtocolVideoDirectory(filepath.Dir(file.Name())); err != nil {
		return nil, err
	}
	token := []byte("canvas-media:" + newID())
	m.mu.Lock()
	m.files[base64.StdEncoding.EncodeToString(token)] = providerStagedFile{filepath.Base(file.Name()), header, info.Size()}
	m.mu.Unlock()
	return token, nil
}

func lookupProviderMedia(ctx context.Context, data []byte) (providerStagedFile, bool) {
	m, _ := ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	if m == nil || len(data) > 256 || !bytes.HasPrefix(data, []byte("canvas-media:")) {
		return providerStagedFile{}, false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	file, ok := m.files[base64.StdEncoding.EncodeToString(data)]
	return file, ok
}

func providerMediaHeader(ctx context.Context, data []byte) []byte {
	if file, ok := lookupProviderMedia(ctx, data); ok {
		return file.header
	}
	return data
}

func takeProviderMedia(ctx context.Context, value string) (providerStagedFile, bool) {
	m, _ := ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	if m == nil {
		return providerStagedFile{}, false
	}
	if _, encoded, found := strings.Cut(value, ","); found {
		value = encoded
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	file, ok := m.files[value]
	delete(m.files, value)
	return file, ok
}

// 每个文件在成功关闭后才加入引用表。失败的临时文件不进入恢复记录。
func (m *providerMediaFiles) stage(write func(io.Writer) error) ([]byte, error) {
	limit, err := m.limit()
	if err != nil {
		return nil, err
	}
	file, err := m.svc.newMediaTemp(0)
	if err != nil {
		return nil, err
	}
	if err = write(&mediaBudgetWriter{dst: file, remaining: limit, svc: m.svc}); err == nil {
		var token []byte
		token, err = m.register(file)
		if err == nil {
			return token, nil
		}
	}
	_ = file.Close()
	_ = os.Remove(file.Name())
	return nil, err
}

type mediaBudgetWriter struct {
	dst       io.Writer
	remaining int64
	svc       *Service
	window    int64
}

func (w *mediaBudgetWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.remaining {
		return 0, StorageCapacityExceeded("生成文件超过账号剩余容量或暂存空间")
	}
	if w.svc != nil && w.window < int64(len(data)) {
		w.window = 8 << 20
		if disk := collectSystemDisk(w.svc.dataDir); disk.Available {
			w.svc.storageMu.Lock()
			free := w.svc.availableStagingBytes(disk.FreeBytes)
			w.svc.storageMu.Unlock()
			if free < uint64(len(data)) {
				return 0, StorageCapacityExceeded("暂存空间不足")
			}
			w.window = int64(min(uint64(w.window), free))
		}
	}
	n, err := w.dst.Write(data)
	w.window -= int64(n)
	w.remaining -= int64(n)
	return n, err
}

func (m *providerMediaFiles) readResponse(ctx context.Context, resp *http.Response, stall *time.Timer) ([]byte, string, error) {
	contentType := resp.Header.Get("Content-Type")
	kind := strings.ToLower(strings.TrimSpace(strings.Split(contentType, ";")[0]))
	reader := bufio.NewReaderSize(mediaDownloadProgress{reader: trackMediaRead(ctx, resp.Body), stall: stall}, 64<<10)
	if stream, _ := ctx.Value(streamedAudioKey{}).(bool); stream {
		body, err := m.readAudioFrames(reader)
		return body, "application/json", err
	}
	if kind == "application/octet-stream" {
		head, _ := reader.Peek(64)
		if prefix := bytes.TrimSpace(head); len(prefix) > 0 && (prefix[0] == '{' || prefix[0] == '[') {
			kind, contentType = "application/json", "application/json"
		}
	}
	if kind == "" || kind == "text/plain" {
		head, _ := reader.Peek(512)
		kind = strings.Split(http.DetectContentType(head), ";")[0]
		if kind != "application/octet-stream" {
			contentType = kind
		}
	}
	if strings.HasPrefix(kind, "image/") || strings.HasPrefix(kind, "video/") || strings.HasPrefix(kind, "audio/") || kind == "application/octet-stream" || kind == "application/ogg" {
		token, err := m.stage(func(dst io.Writer) error {
			size, err := io.Copy(dst, reader)
			if err == nil && resp.ContentLength >= 0 && size != resp.ContentLength {
				return io.ErrUnexpectedEOF
			}
			return err
		})
		if err != nil {
			return nil, "", err
		}
		return token, normalizedMediaMimeType(contentType, providerMediaHeader(ctx, token)), nil
	}
	body, err := m.readMediaJSON(reader, nil)
	return body, contentType, err
}

func (m *providerMediaFiles) readAudioFrames(reader *bufio.Reader) ([]byte, error) {
	var usage map[string]any
	token, err := m.stage(func(dst io.Writer) error {
		for {
			raw, err := m.readMediaJSON(reader, dst)
			if err != nil {
				return err
			}
			raw = bytes.TrimSpace(bytes.TrimPrefix(bytes.TrimSpace(raw), []byte("data:")))
			if len(raw) == 0 || bytes.Equal(raw, []byte("[DONE]")) {
				return nil
			}
			var frame map[string]any
			if err := json.Unmarshal(raw, &frame); err != nil {
				return fmt.Errorf("流式音频帧解析失败：%w", err)
			}
			data, frameUsage, err := protocol.DecodeAudioFrame(frame)
			if err != nil {
				return err
			}
			if _, err := dst.Write(data); err != nil {
				return err
			}
			if frameUsage != nil {
				usage = frameUsage
			}
		}
	})
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"data": token, "usage": usage})
}
