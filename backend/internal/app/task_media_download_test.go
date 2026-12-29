package app

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func withMediaDownloadStallTimeout(t *testing.T, stall time.Duration) {
	t.Helper()
	previous := mediaDownloadStallTimeout
	mediaDownloadStallTimeout = stall
	t.Cleanup(func() { mediaDownloadStallTimeout = previous })
}

func TestDownloadTaskMediaKeepsDevTDOnOriginalPort(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	picture := mediaTestPNG(t)
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected proxy or cross-port request, authenticated=%t", r.Header.Get("Authorization") != "")
		w.WriteHeader(http.StatusForbidden)
	}))
	defer other.Close()
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer local-test-key" {
			t.Error("missing local gateway authorization")
		}
		switch r.URL.Path {
		case "/same":
			http.Redirect(w, r, "/result.png", http.StatusFound)
		case "/other":
			http.Redirect(w, r, other.URL+"/result.png", http.StatusFound)
		case "/result.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(picture)
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", gateway.Listener.Addr().String()+","+other.Listener.Addr().String())
	t.Setenv("CANVAS_DEV_TD_CHANNEL_ID", "dev-td")
	channel := model.ModelChannel{ID: "dev-td", Scope: model.ChannelScopeSystem, Enabled: true, ProxyURL: other.URL}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	config := providerConfig{ChannelID: channel.ID, BaseURL: gateway.URL, APIKey: "local-test-key"}
	if _, _, err := s.downloadTaskMedia(t.Context(), config, "/same", "image", 0); err != nil {
		t.Fatalf("same-origin redirect failed: %v", err)
	}
	// 两个端口分别获准直连，仍不可将本地网关凭据随重定向转给另一个端口。
	if _, _, err := s.downloadTaskMedia(t.Context(), config, "/other", "image", 0); err == nil {
		t.Fatal("expected cross-port redirect to fail")
	}
}

// 慢速结果服务器：总耗时远超停滞阈值，但每段之间都有进度，必须完整下载而不是被总时限截断。
func TestDownloadTaskMediaFinishesSlowButSteadyUpstream(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	withMediaDownloadStallTimeout(t, 300*time.Millisecond)
	s, _ := newMediaRecoveryTestService(t)
	picture := mediaTestPNG(t)
	padded := append(append([]byte{}, picture...), bytes.Repeat([]byte{0}, 4096)...)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.WriteHeader(http.StatusOK)
		flusher := w.(http.Flusher)
		for start := 0; start < len(padded); start += 512 {
			end := min(start+512, len(padded))
			_, _ = w.Write(padded[start:end])
			flusher.Flush()
			time.Sleep(100 * time.Millisecond)
		}
	}))
	defer server.Close()

	started := time.Now()
	name, mimeType, err := s.downloadTaskMedia(context.Background(), providerConfig{}, server.URL+"/result.png", "image", 0)
	if err != nil {
		t.Fatalf("slow but steady download failed: %v", err)
	}
	if elapsed := time.Since(started); elapsed < 3*mediaDownloadStallTimeout {
		t.Fatalf("fixture finished too fast to prove the stall guard resets: %s", elapsed)
	}
	if mimeType != "image/png" {
		t.Fatalf("mime=%s", mimeType)
	}
	data, err := os.ReadFile(s.mediaTempPath(name))
	if err != nil || !bytes.Equal(data, padded) {
		t.Fatalf("staged file mismatch: %v len=%d want=%d", err, len(data), len(padded))
	}
}

func TestDownloadTaskMediaStopsStalledUpstreamAsRetryable(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	t.Run("before-headers", func(t *testing.T) {
		checkStalledMediaDownload(t, nil)
	})
	t.Run("partial-body", func(t *testing.T) {
		checkStalledMediaDownload(t, mediaTestPNG(t)[:8])
	})
}

func checkStalledMediaDownload(t *testing.T, prefix []byte) {
	t.Helper()
	// 看门狗从发起请求前开始计时。为本地 HTTP 建连留出时间，避免半文件场景提前在响应头前超时。
	withMediaDownloadStallTimeout(t, time.Second)
	s, _ := newMediaRecoveryTestService(t)
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(prefix) > 0 {
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Content-Length", "4096")
			_, _ = w.Write(prefix)
			w.(http.Flusher).Flush()
		}
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	defer close(release)

	started := time.Now()
	_, _, err := s.downloadTaskMedia(context.Background(), providerConfig{}, server.URL+"/result.png", "image", 0)
	if !errors.Is(err, errMediaDownloadStalled) {
		t.Fatalf("err=%v, want stalled", err)
	}
	if !retryableMediaRecovery(err) {
		t.Fatal("a stalled download must be retried, not treated as a permanent failure")
	}
	if elapsed := time.Since(started); elapsed > 3*time.Second {
		t.Fatalf("stalled download waited for the total deadline: %s", elapsed)
	}
	entries, err := os.ReadDir(filepath.Join(s.dataDir, "media-staging"))
	if len(prefix) == 0 {
		if !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("unexpected staging directory before response headers: %v", err)
		}
		return
	}
	if err != nil {
		t.Fatalf("expected partial download to reach staging: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("partial staging files left behind: %d", len(entries))
	}
}

// 任务租约失效、服务停止等外部取消不能被说成上游卡住。
func TestDownloadTaskMediaKeepsExternalCancellation(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	withMediaDownloadStallTimeout(t, 5*time.Second)
	s, _ := newMediaRecoveryTestService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer server.Close()

	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(100*time.Millisecond, cancel)
	_, _, err := s.downloadTaskMedia(ctx, providerConfig{}, server.URL+"/result.png", "image", 0)
	if err == nil || errors.Is(err, errMediaDownloadStalled) {
		t.Fatalf("err=%v, want the caller's cancellation", err)
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err=%v, want context.Canceled", err)
	}
}

func TestTaskMediaDownloadUsesOnlyParentDeadline(t *testing.T) {
	ctx, _, stop := taskMediaDownloadContext(context.Background())
	defer stop()
	if _, ok := ctx.Deadline(); ok {
		t.Fatal("unexpected fixed deadline on continuous download")
	}
	parent, cancel := context.WithTimeout(t.Context(), time.Hour)
	defer cancel()
	child, _, finish := taskMediaDownloadContext(parent)
	defer finish()
	want, _ := parent.Deadline()
	if got, ok := child.Deadline(); !ok || !got.Equal(want) {
		t.Fatalf("download deadline %v, want parent deadline %v", got, want)
	}
}

func TestMediaRecoveryShowsSafeFailureReason(t *testing.T) {
	for _, tc := range []struct {
		stage string
		cause error
		want  string
	}{
		{"upload", StorageCapacityExceeded("账号文件容量不足"), "账号文件容量不足"},
		{"upload", QuotaExceeded("当日上传额度不足"), "当日上传额度不足"},
		{"download", errMediaDownloadStalled, "长时间未收到数据"},
		{"upload", context.DeadlineExceeded, "保存文件超时"},
		{"upload", errInvalidArchivedVideo, "文件可能已损坏"},
		{"upload", errors.New("private signed URL"), "上传至云存储失败"},
	} {
		failure := &mediaRecoveryError{stage: tc.stage, cause: tc.cause}
		got := userFacingTaskError(taskFailureMessage(failure))
		if !strings.Contains(got, tc.want) || strings.Contains(got, "private") {
			t.Errorf("message %q, want %q", got, tc.want)
		}
	}
}

func TestMediaDownloadLogErrorIsRedacted(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want string
	}{
		{errMediaDownloadStalled, "结果下载长时间没有进度"},
		{context.DeadlineExceeded, "结果下载超时"},
		{errors.New(`Get "http://example.test/result.png?token=secret": connection reset`), "结果下载失败"},
	} {
		if got := mediaDownloadLogError(tc.err).Error(); got != tc.want {
			t.Fatalf("%v => %s, want %s", tc.err, got, tc.want)
		}
	}
}
