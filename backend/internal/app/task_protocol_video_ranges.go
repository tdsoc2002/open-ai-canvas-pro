package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"
)

const (
	protocolVideoRangeBytes       int64 = 4 << 20
	protocolVideoRangeConcurrency       = 10
	protocolVideoRangeTimeout           = time.Minute
	protocolVideoRangeAttempts          = 4
)

func probeProtocolVideoRange(response *http.Response, maxBytes int64) (protocolVideoResume, error) {
	contentRange, ok := strings.CutPrefix(response.Header.Get("Content-Range"), "bytes 0-0/")
	total, err := strconv.ParseInt(contentRange, 10, 64)
	if !ok || err != nil || total <= 0 {
		return protocolVideoResume{}, nil
	}
	if total > maxProtocolVideoArchiveBytes {
		return protocolVideoResume{}, errProtocolVideoArchiveSize
	}
	if total > maxBytes {
		return protocolVideoResume{}, StorageCapacityExceeded("视频结果超过账号剩余文件容量或暂存空间")
	}
	etag := response.Header.Get("ETag")
	if total <= protocolVideoRangeBytes || !isStrongVideoETag(etag) || !protocolVideoRangeEncodingOK(response) ||
		(response.ContentLength >= 0 && response.ContentLength != 1) {
		return protocolVideoResume{}, nil
	}
	if err := readProtocolVideoRange(response.Body, io.Discard, 1); err != nil {
		return protocolVideoResume{}, nil
	}
	return protocolVideoResume{ETag: etag, Size: total, Source: protocolVideoResponseSource(response)}, nil
}

func protocolVideoRangeEncodingOK(response *http.Response) bool {
	encoding := response.Header.Get("Content-Encoding")
	return encoding == "" || strings.EqualFold(encoding, "identity")
}

func fetchProtocolVideoRanges(ctx context.Context, req *http.Request, path, state string, video protocolVideoResume) error {
	file, err := os.CreateTemp(filepath.Dir(path), "result-video-ranges-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := file.Truncate(video.Size); err != nil {
		return err
	}
	group, rangeCtx := errgroup.WithContext(ctx)
	group.SetLimit(protocolVideoRangeConcurrency)
	var start int64
	for ; start < video.Size && rangeCtx.Err() == nil; start += protocolVideoRangeBytes {
		segmentStart := start
		end := min(start+protocolVideoRangeBytes, video.Size) - 1
		group.Go(func() error {
			return fetchProtocolVideoRange(rangeCtx, req, file, video, segmentStart, end)
		})
	}
	if err := group.Wait(); err != nil {
		return err
	}
	if start < video.Size {
		return ctx.Err()
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := promoteProtocolVideoPart(context.WithoutCancel(ctx), file.Name(), state, path); err != nil {
		return err
	}
	return removeProtocolVideoPartial(path+".part", state)
}

func fetchProtocolVideoRange(ctx context.Context, req *http.Request, file *os.File, video protocolVideoResume, start, end int64) error {
	var err error
	for attempt := 1; attempt <= protocolVideoRangeAttempts; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		attemptCtx, cancel := context.WithTimeout(ctx, protocolVideoRangeTimeout)
		request := req.Clone(attemptCtx)
		request.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", start, end))
		request.Header.Set("If-Range", video.ETag)
		_, _, err = doProviderResponse(request, nil, func(response *http.Response) (bool, error) {
			length := end - start + 1
			expected := fmt.Sprintf("bytes %d-%d/%d", start, end, video.Size)
			if response.StatusCode != http.StatusPartialContent || response.Header.Get("Content-Range") != expected ||
				response.Header.Get("ETag") != video.ETag || protocolVideoResponseSource(response) != video.Source ||
				!protocolVideoRangeEncodingOK(response) || (response.ContentLength >= 0 && response.ContentLength != length) {
				return true, errors.New("视频分段响应与原成片不一致")
			}
			return true, readProtocolVideoRange(response.Body, io.NewOffsetWriter(file, start), length)
		})
		cancel()
		if err == nil || !retryableMediaRecovery(err) || attempt == protocolVideoRangeAttempts {
			return err
		}
		if err := sleepContext(ctx, time.Duration(attempt)*300*time.Millisecond); err != nil {
			return err
		}
	}
	return err
}

func readProtocolVideoRange(body io.Reader, dst io.Writer, length int64) error {
	if _, err := io.CopyN(dst, body, length); err != nil {
		if errors.Is(err, io.EOF) {
			return io.ErrUnexpectedEOF
		}
		return err
	}
	if _, err := io.CopyN(io.Discard, body, 1); !errors.Is(err, io.EOF) {
		if err != nil {
			return err
		}
		return errors.New("视频分段响应超过请求长度")
	}
	return nil
}
