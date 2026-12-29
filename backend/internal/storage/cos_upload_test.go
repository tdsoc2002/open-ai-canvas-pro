package storage

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"hash/crc64"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tencentyun/cos-go-sdk-v5"
)

func TestCOSTransferTimeout(t *testing.T) {
	setting := Settings{Runtime: RuntimePolicy{TransferTimeout: time.Minute}}
	if got := setting.COSTransferTimeout(512<<20 + 1); got != time.Minute+513*time.Second {
		t.Fatalf("transfer timeout = %v", got)
	}
	cause := &COSUploadError{cause: context.DeadlineExceeded}
	if !errors.Is(cause, context.DeadlineExceeded) || cause.Error() != "COS 上传超时" {
		t.Fatalf("unexpected timeout error %v", cause)
	}
}

func TestCOSMultipartUpload(t *testing.T) {
	for _, tc := range []struct {
		name    string
		missing bool
	}{
		{"complete", false},
		{"abort-on-missing-etag", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var completed, aborted atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				query := r.URL.Query()
				if r.Method == http.MethodPost && query.Has("uploads") {
					if r.Header.Get("Content-Type") != "video/mp4" {
						t.Error("missing video content type")
					}
					_, _ = io.WriteString(w, "<InitiateMultipartUploadResult><UploadId>upload</UploadId></InitiateMultipartUploadResult>")
					return
				}
				if query.Get("uploadId") != "upload" {
					t.Error("missing upload ID")
				}
				switch r.Method {
				case http.MethodPut:
					part := query.Get("partNumber")
					hash := crc64.New(crc64.MakeTable(crc64.ECMA))
					n, err := io.Copy(hash, r.Body)
					if err != nil || !((part == "1" && n == cosUploadPartSize) || (part == "2" && n == 1)) {
						t.Errorf("part %s bytes %d: %v", part, n, err)
					}
					w.Header().Set("x-cos-hash-crc64ecma", strconv.FormatUint(hash.Sum64(), 10))
					if !tc.missing || part != "2" {
						w.Header().Set("ETag", "etag-"+part)
					}
				case http.MethodPost:
					var body cos.CompleteMultipartUploadOptions
					if err := xml.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Parts) != 2 ||
						body.Parts[0].ETag != "etag-1" || body.Parts[1].ETag != "etag-2" {
						t.Errorf("unexpected parts %v: %v", body.Parts, err)
					}
					completed.Store(true)
					_, _ = io.WriteString(w, "<CompleteMultipartUploadResult><ETag>done</ETag></CompleteMultipartUploadResult>")
				case http.MethodDelete:
					aborted.Store(true)
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Errorf("unexpected method %s", r.Method)
				}
			}))
			defer server.Close()
			t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", server.Listener.Addr().String())
			setting := Settings{Provider: tencentCOSProvider, Endpoint: server.URL, Bucket: "test-1250000000", AccessKeyID: "test-id", AccessKeySecret: "test-key"}
			data := make([]byte, cosUploadPartSize+1)
			tag, err := PutOSSObjectContext(t.Context(), setting, "video.mp4", "video/mp4", int64(len(data)), bytes.NewReader(data))
			if tc.missing {
				if err == nil || err.Error() != "COS 上传失败" || !aborted.Load() || completed.Load() {
					t.Fatalf("expected aborted multipart upload, got %q, %v", tag, err)
				}
			} else if err != nil || tag != "done" || !completed.Load() || aborted.Load() {
				t.Fatalf("expected complete multipart upload, got %q, %v", tag, err)
			}
		})
	}
}
