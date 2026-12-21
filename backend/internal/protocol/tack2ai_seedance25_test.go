package protocol

import (
	"context"
	"reflect"
	"testing"
)

func TestTDSeedance25VideoContract(t *testing.T) {
	const provider = "tack2ai-seedance-25-td"
	const model = "doubao-seedance-2-5-260628"
	adapter := officialPackageAdapter(t, provider+".yingce-plugin", provider)
	draft := adapter.Metadata().VideoDrafts[model]
	if draft.Resolution != "480p" || !reflect.DeepEqual(draft.FinalResolutions, []string{"1080p", "4k"}) {
		t.Fatalf("unexpected draft targets: %+v", draft)
	}
	build := func(t *testing.T, req GenerationRequest, options map[string]any) map[string]any {
		t.Helper()
		if req.Extra == nil {
			req.Extra = map[string]any{}
		}
		req.Extra["idempotencyKey"] = "canvas-task"
		if options != nil {
			req.ProviderOptions = map[string]map[string]any{provider: {"parameters": options}}
		}
		spec, err := adapter.BuildCreate(context.Background(), RequestContext{Request: req})
		if err != nil {
			t.Fatal(err)
		}
		if spec.Method != "POST" || spec.Path != "/v1/videos" || spec.Headers["X-TD-Contract"] != "td.video.v1" ||
			spec.Headers["Idempotency-Key"] != "canvas-task" || spec.Headers["X-Canvas-Task-ID"] != "canvas-task" {
			t.Fatalf("unexpected TD request path or headers: %s %+v", spec.Path, spec.Headers)
		}
		return manifestTestBody(t, spec)
	}
	base := GenerationRequest{Model: model, Capability: CapabilityVideo, Prompt: "湖面", AspectRatio: "16:9", Duration: 4}
	output := map[string]any{
		"return_last_frame": false, "watermark": false, "output_format": "mov",
		"execution_expires_after": float64(3600), "priority": float64(0), "service_tier": "default",
	}
	for _, target := range []string{"480p", "720p", "1080p", "4k"} {
		t.Run("normal-"+target, func(t *testing.T) {
			req := base
			req.Resolution = target
			body := build(t, req, output)
			params := body["parameters"].(map[string]any)
			if body["mode"] != "text_to_video" || body["resolution"] != target || body["duration"] != float64(4) || body["ratio"] != "16:9" || params["generate_audio"] != false {
				t.Fatalf("normal request: %#v", body)
			}
			delete(params, "generate_audio")
			if !reflect.DeepEqual(params, output) {
				t.Fatalf("output parameters: %#v", params)
			}
		})
	}
	t.Run("auto-edit", func(t *testing.T) {
		req := base
		req.Operation, req.Duration, req.Resolution = "inpaint", 0, "2160p"
		req.Extra = map[string]any{"videoSeconds": "-1"}
		req.Videos = []MediaReference{{URL: "https://example.com/video.mp4", Role: "edit_source"}}
		body := build(t, req, nil)
		if body["duration"] != float64(-1) || body["resolution"] != "4k" || body["parameters"].(map[string]any)["omni_reference_task_type"] != "edit" {
			t.Fatalf("edit request: %#v", body)
		}
	})
	t.Run("first-last", func(t *testing.T) {
		req := base
		req.Prompt, req.Resolution = "", "480p"
		req.Images = []MediaReference{{URL: "https://example.com/a.jpg", Role: "first_frame"}, {URL: "https://example.com/b.jpg", Role: "last_frame"}}
		body := build(t, req, nil)
		want := []any{map[string]any{"url": req.Images[0].URL, "type": "first_frame"}, map[string]any{"url": req.Images[1].URL, "type": "last_frame"}}
		if body["mode"] != "first_last_frame" || body["ratio"] != "adaptive" || !reflect.DeepEqual(body["input"].(map[string]any)["media"], want) {
			t.Fatalf("frame request: %#v", body)
		}
	})
	t.Run("last-frame-response", func(t *testing.T) {
		state, err := adapter.ParsePoll(context.Background(), PollContext{TaskID: "public-id"}, []byte(`{"id":"public-id","status":"completed","metadata":{"url":"https://example.com/video.mov","last_frame_url":"https://example.com/end.jpg"}}`))
		if err != nil || state.Status != StatusSucceeded || state.Result == nil || len(state.Result.Videos) != 1 || len(state.Result.Images) != 1 ||
			state.Result.Videos[0].URL != "https://example.com/video.mov" || state.Result.Images[0].URL != "https://example.com/end.jpg" {
			t.Fatalf("last frame: %#v, %v", state, err)
		}
	})
	t.Run("poll-states", func(t *testing.T) {
		for _, tc := range []struct {
			body    string
			status  Status
			message string
		}{
			{`{"status":"queued","metadata":{"last_frame_url":"https://example.com/frame.jpg"}}`, StatusPending, ""},
			{`{"status":"in_progress"}`, StatusProcessing, ""},
			{`{"error":{"message":"denied"}}`, StatusFailed, "denied"},
			{`{"error":"declined"}`, StatusFailed, "declined"},
			{`{"status":"completed","error":{"message":"render failed"}}`, StatusFailed, "render failed"},
		} {
			state, err := adapter.ParsePoll(t.Context(), PollContext{TaskID: "public-id"}, []byte(tc.body))
			if err != nil || state.Status != tc.status || state.Message != tc.message || state.Result != nil {
				t.Errorf("%s: got %+v, %v", tc.body, state, err)
			}
		}
	})
	t.Run("conflicting-controls", func(t *testing.T) {
		img := MediaReference{URL: "https://example.com/frame.jpg", Role: "first_frame"}
		ref := MediaReference{URL: "https://example.com/reference.mp4", Role: "reference_video"}
		for _, tc := range []struct {
			name, mode, operation string
			images, videos        []MediaReference
			params                map[string]any
		}{
			{name: "audio-overrides-quote", params: map[string]any{"generate_audio": true}},
			{name: "watermark-override", params: map[string]any{"watermark": true}},
			{name: "text-with-video", mode: "text_to_video", videos: []MediaReference{ref}},
			{name: "image-with-video", mode: "image_to_video", videos: []MediaReference{ref}},
			{name: "missing-last-frame", mode: "first_last_frame", images: []MediaReference{img}},
			{name: "missing-reference", mode: "multi_ref"},
			{name: "reference-on-text", params: map[string]any{"omni_reference_task_type": "reference"}},
			{name: "bypass-extend", operation: "extend", params: map[string]any{"omni_reference_task_type": "reference"}},
			{name: "replace-edit", operation: "inpaint", videos: []MediaReference{ref}, params: map[string]any{"omni_reference_task_type": "extend"}},
		} {
			req := base
			req.Images, req.Videos, req.Operation = tc.images, tc.videos, tc.operation
			options := map[string]any{}
			if tc.mode != "" {
				options["mode"] = tc.mode
			}
			if tc.params != nil {
				options["parameters"] = tc.params
			}
			req.ProviderOptions = map[string]map[string]any{provider: options}
			if _, err := adapter.BuildCreate(t.Context(), RequestContext{Request: req}); err == nil {
				t.Errorf("accepted conflicting input: %s", tc.name)
			}
		}
	})
	t.Run("explicit-reference-mode", func(t *testing.T) {
		req := base
		req.Images = []MediaReference{{URL: "https://example.com/image.jpg", Role: "reference_image"}}
		req.ProviderOptions = map[string]map[string]any{provider: {"mode": "multi_ref"}}
		if got := build(t, req, nil); got["mode"] != "multi_ref" || got["ratio"] != "16:9" {
			t.Fatalf("explicit reference mode: %#v", got)
		}
	})
	t.Run("draft-with-references", func(t *testing.T) {
		req := base
		req.Resolution, req.VideoDraft = draft.Resolution, &VideoDraftRequest{Create: true}
		req.Videos = []MediaReference{{URL: "https://example.com/in.mp4", Role: "reference_video"}}
		req.GenerateAudio = true
		tools := []any{map[string]any{"type": "web_search"}}
		body := build(t, req, map[string]any{"omni_reference_task_type": "extend", "tools": tools})
		params := body["parameters"].(map[string]any)
		if body["mode"] != "multi_ref" || body["ratio"] != "adaptive" || body["input"] == nil || body["resolution"] != "480p" ||
			params["draft"] != true || params["generate_audio"] != true || params["omni_reference_task_type"] != "extend" || !reflect.DeepEqual(params["tools"], tools) {
			t.Fatalf("draft request: %#v", body)
		}
	})
	for _, target := range draft.FinalResolutions {
		t.Run("final-"+target, func(t *testing.T) {
			req := base
			req.Resolution, req.VideoDraft = target, &VideoDraftRequest{TaskID: "public-draft"}
			req.GenerateAudio, req.Watermark = true, true
			req.Images = []MediaReference{{URL: "https://example.com/expired.jpg"}}
			want := map[string]any{"model": model, "resolution": target, "draft_task_id": "public-draft"}
			if got := build(t, req, nil); !reflect.DeepEqual(got, want) {
				t.Fatalf("creative fields leaked into finalization: %#v", got)
			}
			want["parameters"] = output
			if got := build(t, req, output); !reflect.DeepEqual(got, want) {
				t.Fatalf("finalization output controls: %#v", got)
			}
		})
	}
	for _, tc := range []struct {
		target string
		create bool
		params map[string]any
	}{
		{"4k", true, nil}, {"480p", false, nil}, {"720p", false, nil}, {"2k", false, nil},
		{"4k", false, map[string]any{"generate_audio": true}}, {"4k", false, map[string]any{"priority": -1}},
		{"4k", false, map[string]any{"service_tier": "flex"}}, {"4k", false, map[string]any{"output_format": "avi"}},
		{"4k", false, map[string]any{"callback_url": "https://example.com/callback"}},
	} {
		req := base
		req.Resolution, req.VideoDraft = tc.target, &VideoDraftRequest{TaskID: "public-draft"}
		if tc.create {
			req.VideoDraft = &VideoDraftRequest{Create: true}
		}
		req.ProviderOptions = map[string]map[string]any{provider: {"parameters": tc.params}}
		if _, err := adapter.BuildCreate(context.Background(), RequestContext{Request: req}); err == nil {
			t.Errorf("accepted invalid resolution or controls: %+v", tc)
		}
	}
}
