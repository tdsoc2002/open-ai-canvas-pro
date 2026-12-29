package handler

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"yingce/backend/internal/service"
)

func mediaRelayPath(path string) bool {
	for _, suffix := range []string{"/images/generations", "/images/edits", "/audio/speech", "/videos", "/videos/generations", "/video/generations", "/video/create", "/contents/generations/tasks", "/v2/video_generation", ":generateContent", ":streamGenerateContent", ":predictLongRunning"} {
		if strings.HasSuffix(path, suffix) {
			return true
		}
	}
	return false
}

func readRelayRequest(c *gin.Context, svc *service.Service, path string, limit int64) (*service.RelayMediaBody, error) {
	req := c.Request
	contentType := req.Header.Get("Content-Type")
	kind, _, _ := mime.ParseMediaType(contentType)
	if req.Method == http.MethodPost && mediaRelayPath(path) && (kind == "application/json" || kind == "multipart/form-data") &&
		(req.ContentLength > limit || req.ContentLength < 0) {
		p, err := svc.ReadRelayMedia(req.Context(), req.Body, contentType, limit, "")
		if err != nil {
			return nil, err
		}
		// 分块的小请求仍按完整正文做 Token 估算与流式用量注入。
		if req.ContentLength < 0 && p.Size <= limit && p.Size > 64<<10 {
			defer p.Close()
			body, err := io.ReadAll(p.Reader())
			return &service.RelayMediaBody{Metadata: body, Size: int64(len(body))}, err
		}
		if req.ContentLength >= 0 && req.ContentLength != p.Size {
			p.Close()
			return nil, io.ErrUnexpectedEOF
		}
		return p, nil
	}
	if req.ContentLength > limit {
		return nil, &http.MaxBytesError{Limit: limit}
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, req.Body, limit))
	return &service.RelayMediaBody{Metadata: body, Size: int64(len(body))}, err
}

func sendRelayJSON(c *gin.Context, status int, p *service.RelayMediaBody, secret string) error {
	c.Header("Content-Type", "application/json; charset=utf-8")
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Status(status)
	return copyRelayBytes(c.Writer, p.Reader(), newRelayStreamRedactor(secret), true)
}

func copyRelayBytes(dst io.Writer, src io.Reader, redactor *relayStreamRedactor, final bool) error {
	if len(redactor.secret) == 0 {
		_, err := io.Copy(dst, src)
		return err
	}
	buf := make([]byte, 32<<10)
	for {
		n, err := src.Read(buf)
		if n > 0 || err == io.EOF && final {
			if _, writeErr := dst.Write(redactor.Push(buf[:n], err == io.EOF && final)); writeErr != nil {
				return writeErr
			}
		}
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

// 单行超出缓冲区时按片读取，不能把下一条事件提前消费掉。
type relayEventLine struct {
	reader *bufio.Reader
	part   []byte
	done   bool
}

func (r *relayEventLine) Read(p []byte) (int, error) {
	if len(r.part) == 0 {
		if r.done {
			return 0, io.EOF
		}
		line, err := r.reader.ReadSlice('\n')
		if err != nil && err != bufio.ErrBufferFull && err != io.EOF {
			return 0, err
		}
		r.part, r.done = line, err != bufio.ErrBufferFull
		if len(line) == 0 {
			return 0, io.EOF
		}
	}
	n := copy(p, r.part)
	r.part = r.part[n:]
	return n, nil
}

func streamMediaEvents(c *gin.Context, svc *service.Service, resp *http.Response, limit int64, secret string) ([]byte, error) {
	c.Header("Content-Type", "text/event-stream; charset=utf-8")
	c.Header("Cache-Control", "no-cache, no-store, no-transform")
	c.Header("X-Accel-Buffering", "no")
	c.Status(resp.StatusCode)
	c.Writer.WriteHeaderNow()
	c.Writer.Flush()
	var captured bytes.Buffer
	redactor := newRelayStreamRedactor(secret)
	r := bufio.NewReaderSize(resp.Body, 64<<10)
	for {
		line, err := r.ReadSlice('\n')
		if err != nil && err != bufio.ErrBufferFull && err != io.EOF {
			return captured.Bytes(), err
		}
		if err == bufio.ErrBufferFull {
			payload, ok := bytes.CutPrefix(line, []byte("data:"))
			if !ok || !bytes.HasPrefix(bytes.TrimSpace(payload), []byte("{")) || limit <= 5 {
				return captured.Bytes(), errSystemProxyResponseTooLarge
			}
			frame, readErr := svc.ReadRelayMedia(c.Request.Context(), &relayEventLine{reader: r, part: payload}, "application/json", limit-5, "")
			if readErr != nil {
				return captured.Bytes(), readErr
			}
			captured.WriteString("data:")
			captured.Write(frame.Metadata)
			limit -= int64(len(frame.Metadata) + 5)
			writeErr := copyRelayBytes(c.Writer, io.MultiReader(strings.NewReader("data:"), frame.Reader()), redactor, false)
			frame.Close()
			if writeErr != nil {
				return captured.Bytes(), writeErr
			}
		} else {
			meta := line
			payload, ok := bytes.CutPrefix(line, []byte("data:"))
			if ok && len(payload) >= 256 && bytes.HasPrefix(bytes.TrimSpace(payload), []byte("{")) && json.Valid(payload) {
				frame, readErr := svc.RelayEventMetadata(payload, limit-5)
				if readErr != nil {
					return captured.Bytes(), readErr
				}
				meta = append([]byte("data:"), frame...)
			}
			limit -= int64(len(meta))
			if limit < 0 {
				return captured.Bytes(), errSystemProxyResponseTooLarge
			}
			captured.Write(meta)
			if _, writeErr := c.Writer.Write(redactor.Push(line, err == io.EOF)); writeErr != nil {
				return captured.Bytes(), writeErr
			}
		}
		c.Writer.Flush()
		if err == io.EOF {
			return captured.Bytes(), nil
		}
	}
}

func relayBodyFailure(c *gin.Context) {
	if !c.Writer.Written() {
		c.Header("Content-Length", "")
		c.Header("Content-Type", "")
		fail(c, http.StatusBadGateway, errors.New("渠道媒体读取失败"))
		return
	}
	_ = c.Error(errors.New("渠道媒体传输中断"))
	c.Abort()
	panic(http.ErrAbortHandler)
}

func relayStreamFailure(c *gin.Context) {
	_ = c.Error(errors.New("渠道事件流中断或超过元数据限制"))
	_, _ = io.WriteString(c.Writer, "\n\nevent: error\ndata: {\"error\":{\"message\":\"渠道事件流中断或超过元数据限制\"}}\n\n")
	c.Writer.Flush()
	c.Abort()
}
