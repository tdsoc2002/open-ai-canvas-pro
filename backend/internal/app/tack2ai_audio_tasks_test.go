package app

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"yingce/backend/internal/protocol"
)

func installTack2AIAudioTasks(t *testing.T, runtime *pluginRuntime) {
	t.Helper()
	name := tack2aiAudioTaskProtocol + ".yingce-plugin"
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", name))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := runtime.install(data, name); err != nil {
		t.Fatal(err)
	}
}

func TestTack2AIAudioTaskDelivery(t *testing.T) {
	runtime := tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, runtime)
	a, ok := runtime.registrySnapshot().Resolve(tack2aiAudioTaskProtocol)
	if !ok {
		t.Fatal("audio task protocol missing")
	}
	for _, tc := range []struct {
		status, delivery string
		want             protocol.Status
	}{
		{"succeeded", "failed", protocol.StatusFailed},
		{"succeeded", "processing", protocol.StatusProcessing},
		{"queued", "", protocol.StatusPending},
		{"cancelled", "", protocol.StatusCancelled},
		{"succeeded", "ready", protocol.StatusSucceeded},
	} {
		t.Run(tc.status+"-"+tc.delivery, func(t *testing.T) {
			body := []byte(fmt.Sprintf(`{"task_id":"task","status":%q,"delivery_status":%q,"artifacts":[{"content_url":"/clip"}]}`, tc.status, tc.delivery))
			state, err := a.ParsePoll(t.Context(), protocol.PollContext{TaskID: "task"}, body)
			if err != nil || state.Status != tc.want || protocolResultHasOutput("audio", state.Result) != (tc.want == protocol.StatusSucceeded) {
				t.Fatalf("unexpected delivery state: %+v, err=%v", state, err)
			}
		})
	}
}

func TestTack2AIAudioTaskReferenceURLs(t *testing.T) {
	runtime := tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, runtime)
	a, ok := runtime.registrySnapshot().Resolve(tack2aiAudioTaskProtocol)
	if !ok {
		t.Fatal("audio task protocol missing")
	}
	for _, key := range []string{"images", "audios"} {
		t.Run(key, func(t *testing.T) {
			req := protocol.GenerationRequest{Model: "audio", Prompt: "清晨", Extra: map[string]any{"idempotencyKey": "test"}}
			refs := &req.Audios
			if key == "images" {
				refs = &req.Images
			}
			for _, bad := range []protocol.MediaReference{{DataURL: "data:audio/mpeg;base64,Zg=="}, {URL: "https://127.0.0.1/file"}, {URL: "http://example.com/file"}} {
				*refs = []protocol.MediaReference{bad}
				if _, err := a.BuildCreate(t.Context(), protocol.RequestContext{Request: req}); err == nil {
					t.Errorf("accepted invalid %s reference", key)
				}
			}
			*refs = []protocol.MediaReference{{URL: "https://example.com/a", Order: 2}, {URL: "https://example.com/b", Order: 1}}
			spec := tack2aiAuditCreate(t, a, req)
			actual, _ := protocolBodyObject(spec.Body)[key].([]any)
			if len(actual) != 2 || actual[0] != (*refs)[1].URL || actual[1] != (*refs)[0].URL {
				t.Fatalf("incorrect order for %s: %v", key, actual)
			}
		})
	}
}
