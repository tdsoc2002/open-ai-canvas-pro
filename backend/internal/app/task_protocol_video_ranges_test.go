package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/protocol"
)

func TestProtocolVideoArchiveParallelRangesAndFallback(t *testing.T) {
	allowLoopbackProviderTest(t)
	content := make([]byte, 2*protocolVideoRangeBytes+17)
	for start, value := int64(0), byte(1); start < int64(len(content)); start, value = start+protocolVideoRangeBytes, value+1 {
		copy(content[start:], bytes.Repeat([]byte{value}, int(min(protocolVideoRangeBytes, int64(len(content))-start))))
	}
	for _, tc := range []struct {
		name     string
		fallback bool
	}{
		{name: "parallel"},
		{name: "changed etag falls back", fallback: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, _ := newMediaRecoveryTestService(t)
			var ranges, full atomic.Int32
			concurrent := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "video/mp4")
				w.Header().Set("ETag", `"same-result"`)
				rangeHeader := r.Header.Get("Range")
				if rangeHeader == "" {
					full.Add(1)
					w.Header().Set("Content-Length", strconv.Itoa(len(content)))
					_, _ = w.Write(content)
					return
				}
				var start, end int64
				if n, err := fmt.Sscanf(rangeHeader, "bytes=%d-%d", &start, &end); err != nil || n != 2 || start < 0 || end < start || end >= int64(len(content)) {
					t.Errorf("unexpected Range: %q", rangeHeader)
					http.Error(w, "invalid range", http.StatusBadRequest)
					return
				}
				if rangeHeader != "bytes=0-0" {
					if r.Header.Get("If-Range") != `"same-result"` || start%protocolVideoRangeBytes != 0 || end != min(start+protocolVideoRangeBytes, int64(len(content)))-1 {
						t.Errorf("unexpected segment request: %q, If-Range=%q", rangeHeader, r.Header.Get("If-Range"))
					}
					if ranges.Add(1) == 2 {
						close(concurrent)
					}
					if tc.fallback {
						w.Header().Set("ETag", `"different-result"`)
					} else {
						select {
						case <-concurrent:
						case <-r.Context().Done():
							return
						}
					}
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(content)))
				w.Header().Set("Content-Length", strconv.FormatInt(end-start+1, 10))
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write(content[start : end+1])
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			path := s.mediaTempPath("result-video-test")
			_, err := s.fetchProtocolVideoArchive(ctx, "media-user", providerConfig{BaseURL: server.URL}, protocol.RequestSpec{Method: http.MethodGet, Path: "/content"}, path, 0)
			if err != nil {
				t.Fatal(err)
			}
			if tc.fallback {
				if ranges.Load() == 0 || full.Load() != 1 {
					t.Fatalf("expected serial fallback after attempting ranges, ranges=%d full=%d", ranges.Load(), full.Load())
				}
			} else if ranges.Load() != 3 || full.Load() != 0 {
				t.Fatalf("expected three parallel ranges, ranges=%d full=%d", ranges.Load(), full.Load())
			}
			data, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(data, content) {
				t.Fatalf("archive bytes differ: size=%d error=%v", len(data), err)
			}
		})
	}
}

func TestProtocolVideoRangeAcceptsLargeResultWithinCapacity(t *testing.T) {
	const size int64 = 513 << 20
	recorder := httptest.NewRecorder()
	recorder.Header().Set("Content-Range", fmt.Sprintf("bytes 0-0/%d", size))
	recorder.Header().Set("ETag", `"large-video"`)
	recorder.WriteHeader(http.StatusPartialContent)
	_, _ = recorder.Write([]byte{0})
	response := recorder.Result()
	defer response.Body.Close()
	response.Request = httptest.NewRequest(http.MethodGet, "/content", nil)
	resume, err := probeProtocolVideoRange(response, size)
	if err != nil || resume.Size != size {
		t.Fatalf("large video probe: size=%d error=%v", resume.Size, err)
	}
}

func TestProtocolVideoArchiveRejectsOverCapacityBeforeReading(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, status := range []int{http.StatusOK, http.StatusPartialContent} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			s, _ := newMediaRecoveryTestService(t)
			const capacity int64 = 1 << 20
			const size = capacity + 1
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "video/mp4")
				if status == http.StatusPartialContent {
					w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-0/%d", size))
					w.Header().Set("Content-Length", "1")
				} else {
					w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
				}
				w.WriteHeader(status)
			}))
			defer server.Close()
			path := s.mediaTempPath("result-video-too-large")
			_, err := s.fetchProtocolVideoArchive(context.Background(), "media-user", providerConfig{BaseURL: server.URL}, protocol.RequestSpec{Method: http.MethodGet, Path: "/content"}, path, capacity)
			var appErr *AppError
			if !errors.As(err, &appErr) || appErr.Reason != ReasonStorageCapacity {
				t.Fatalf("expected a storage capacity error, got %v", err)
			}
			if _, err := os.Stat(path + ".part"); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("oversize download created a staging file: %v", err)
			}
		})
	}
}
