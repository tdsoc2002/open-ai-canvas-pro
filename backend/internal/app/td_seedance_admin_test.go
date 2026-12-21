package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestTDSeedanceAdminModelPolling(t *testing.T) {
	allowLoopbackProviderTest(t)
	const provider = "tack2ai-seedance-25-td"
	adapter := imageParameterTestAdapter(t, provider, provider)
	for _, tc := range []struct {
		name      string
		operation string
		taskID    string
		detached  bool
	}{
		{"admin", "admin_model_test", "", false},
		{"persistent", "admin_model_test", "task", true},
		{"generation", "text_to_video", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var creates, polls, downloads atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.Method + " " + r.URL.Path {
				case "POST /v1/videos":
					creates.Add(1)
					fmt.Fprint(w, `{"id":"td-video","status":"queued"}`)
				case "GET /v1/videos/td-video":
					polls.Add(1)
					fmt.Fprint(w, `{"id":"td-video","status":"completed"}`)
				case "GET /v1/videos/td-video/content":
					downloads.Add(1)
					w.Header().Set("Content-Type", "video/mp4")
					fmt.Fprint(w, "video-fixture")
				default:
					t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			ctx = context.WithValue(ctx, providerAnalyticsKey{}, providerAnalyticsContext{Operation: tc.operation, TaskID: tc.taskID})
			input := canvasGenerationInput{Mode: "video", Prompt: "test", Config: providerConfig{
				BaseURL: server.URL, APIKey: "fixture", InterfaceType: provider, Model: "doubao-seedance-2-5-260628",
				VideoSeconds: "5", Size: "16:9", VQuality: "720p",
			}}
			output, err := runProtocolAdapterTaskWithPolicy(ctx, input, adapter, fastVideoPollPolicy())
			if creates.Load() != 1 {
				t.Fatalf("expected one submission, got %d: %v", creates.Load(), err)
			}
			if tc.detached {
				var pending providerStatePendingError
				if !errors.As(err, &pending) || !pending.Detached || pending.TaskID != "td-video" || polls.Load() != 0 || downloads.Load() != 0 {
					t.Fatalf("expected detached receipt, poll=%d download=%d err=%v", polls.Load(), downloads.Load(), err)
				}
			} else if err != nil || output["mode"] != "video" || polls.Load() != 1 || downloads.Load() != 1 {
				t.Fatalf("expected completed admin test, poll=%d download=%d err=%v", polls.Load(), downloads.Load(), err)
			}
		})
	}
}
