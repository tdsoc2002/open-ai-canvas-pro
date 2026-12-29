package app

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"sync"

	"yingce/backend/internal/model"
)

// multipart.Writer 只组装表单字段和分界符。大文件在发出请求时按顺序从已校验的资源读取。
type providerMultipart struct {
	bytes.Buffer
	ctx   context.Context
	parts []multipartSource
	total int64
}

type multipartSource struct {
	at       int
	resource *model.Resource
	service  *Service
}

func (b *providerMultipart) source(value string) *model.Resource {
	files, _ := b.ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	if files == nil {
		return nil
	}
	return files.inputs[value]
}

func (b *providerMultipart) add(resource *model.Resource) {
	files := b.ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	b.parts = append(b.parts, multipartSource{b.Len(), resource, files.svc})
	b.total += resource.Size
}

func (b *providerMultipart) body() io.Reader {
	if len(b.parts) == 0 {
		return bytes.NewReader(b.Bytes())
	}
	reader, writer := io.Pipe()
	return &multipartStream{PipeReader: reader, writer: writer, form: b}
}

type multipartStream struct {
	*io.PipeReader
	once   sync.Once
	writer *io.PipeWriter
	form   *providerMultipart
}

func (s *multipartStream) Read(p []byte) (int, error) {
	s.once.Do(func() {
		go func() {
			_ = s.writer.CloseWithError(s.form.send(s.writer))
		}()
	})
	return s.PipeReader.Read(p)
}

func (b *providerMultipart) send(dst io.Writer) error {
	offset := 0
	for _, part := range b.parts {
		if _, err := dst.Write(b.Bytes()[offset:part.at]); err != nil {
			return err
		}
		offset = part.at
		r := part.resource
		stream, err := part.service.openResourceRange(r.UserID, r, "")
		if err != nil {
			return err
		}
		if stream.StatusCode != http.StatusOK {
			_ = stream.Body.Close()
			return fmt.Errorf("读取参考素材失败：HTTP %d", stream.StatusCode)
		}
		n, err := io.Copy(dst, io.LimitReader(trackMediaRead(b.ctx, stream.Body), r.Size+1))
		_ = stream.Body.Close()
		if err != nil {
			return err
		}
		if n != r.Size {
			return fmt.Errorf("参考文件大小与已登记的资源不一致")
		}
	}
	_, err := dst.Write(b.Bytes()[offset:])
	return err
}
