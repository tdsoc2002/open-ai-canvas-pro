package app

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"net/http"
	"os"

	"yingce/backend/internal/model"
)

// 只有来源读取失败才报修。浏览器取消、提前关闭或请求部分字节都不当作完整文件损坏。
func (s *Service) openCheckedOriginal(resource *model.Resource, byteRange string) (*ResourceStream, error) {
	owner, id := resource.UserID, resource.ID
	digest, err := s.repo.OriginalDigest(owner, id)
	if err != nil {
		return nil, err
	}
	report := func(cause error) error { return errors.Join(cause, s.repo.RequestOriginalRepair(owner, id)) }
	stream, err := s.openResourceRange(owner, resource, byteRange)
	if err != nil {
		if byteRange != "" && classifyStorageError(err).Code != "NoSuchKey" && !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		return nil, report(err)
	}
	if err := checkOriginalStream(stream, digest, byteRange, report); err != nil {
		_ = stream.Body.Close()
		return nil, err
	}
	return stream, nil
}

func checkOriginalStream(stream *ResourceStream, digest, byteRange string, report func(error) error) error {
	size := stream.Resource.Size
	if local, ok := stream.Body.(*os.File); ok {
		info, err := local.Stat()
		if err != nil {
			return report(err)
		}
		if info.Size() != size {
			return report(errMediaObjectMissing)
		}
		// Range 交给 ServeContent 定位。整件和远程流共用校验，HEAD 不读正文。
		if byteRange != "" || digest == "" {
			return nil
		}
	}
	if stream.StatusCode == http.StatusPartialContent {
		if byteRange == "" {
			return report(io.ErrUnexpectedEOF)
		}
		size = stream.ContentLength
		digest = ""
	} else if stream.StatusCode != http.StatusOK || stream.ContentLength >= 0 && stream.ContentLength != size {
		return report(errMediaObjectMissing)
	}
	if size >= 0 {
		stream.ContentLength = size
		reader := &originalReader{ReadCloser: stream.Body, left: size, digest: digest, report: report}
		if digest != "" {
			reader.sum = sha256.New()
		}
		stream.Body = reader
	}
	return nil
}

type originalReader struct {
	io.ReadCloser
	left   int64
	digest string
	sum    hash.Hash
	report func(error) error
}

func (r *originalReader) Read(p []byte) (int, error) {
	if r.left == 0 {
		return 0, io.EOF
	}
	n, err := r.ReadCloser.Read(p)
	r.left -= int64(n)
	if r.sum != nil {
		_, _ = r.sum.Write(p[:n])
	}
	if errors.Is(err, io.EOF) && r.left > 0 {
		err = io.ErrUnexpectedEOF
	}
	if err != nil && !errors.Is(err, io.EOF) {
		return 0, r.report(err)
	}
	// 不发送校验失败的最后一个分块，让客户端能识别截断并重新下载。
	if r.left < 0 || r.left == 0 && r.sum != nil && hex.EncodeToString(r.sum.Sum(nil)) != r.digest {
		return 0, r.report(errMediaObjectMissing)
	}
	return n, err
}
