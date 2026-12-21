package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
)

func TestTack2AIImageEditAndArtifactContract(t *testing.T) {
	registry := tack2aiTestRuntime(t).registrySnapshot()
	a, ok := registry.Resolve("tack2ai-image")
	if !ok || a.Metadata().IdempotentCreate || !a.Metadata().RequiresPublicMediaURLs {
		t.Fatal("expected a non-retrying TD image provider")
	}
	ctx := withProtocolRegistry(t.Context(), registry)
	input := canvasGenerationInput{Mode: "image", Config: providerConfig{InterfaceType: a.Metadata().ID}}
	for _, mask := range []*providerMedia{nil, {StorageKey: "resource:mask"}} {
		input.Mask = mask
		policy := providerMediaHydrationPolicyFor(ctx, input)
		if !policy.requireURL || !policy.preferURL {
			t.Fatal("saved TD references need signed URLs")
		}
		if _, err := referenceMediaPolicy(policy, "base64", mask != nil); err == nil {
			t.Fatal("Base64 transport must be rejected before the HTTP request")
		}
	}
	request := protocol.GenerationRequest{
		Model: "muse-image", Prompt: "change the cup color", Extra: map[string]any{},
		Images: []protocol.MediaReference{
			{Order: 3, URL: "https://example.com/b.jpg"},
			{Order: 2, Role: "mask", URL: "https://example.com/mask.png"},
			{Order: 1, URL: "https://example.com/a.webp"},
		},
	}
	spec := tack2aiAuditCreate(t, a, request)
	body := protocolBodyObject(spec.Body)
	refs, _ := body["image"].([]any)
	if spec.Path != "/v1/images/edits" || spec.ContentType != "application/json" || len(spec.Files) != 0 ||
		len(refs) != 2 || refs[0] != request.Images[2].URL || refs[1] != request.Images[0].URL || body["mask"] != request.Images[1].URL {
		t.Fatalf("unexpected image order or mask: %v", body)
	}
	for _, source := range []protocol.MediaReference{
		{DataURL: "data:image/png;base64,YQ=="}, {URL: "http://example.com/a.png"}, {URL: "https://127.0.0.1/a.png"},
	} {
		bad := request
		bad.Images = []protocol.MediaReference{request.Images[0], source}
		if _, err := a.BuildCreate(ctx, protocol.RequestContext{Request: bad}); err == nil || !strings.Contains(err.Error(), "HTTPS") {
			t.Fatalf("expected a public HTTPS validation error, got %v", err)
		}
	}
	config := providerConfig{BaseURL: "https://example.com"}
	manifest := protocol.RequestSpec{Method: "GET", Path: "/v1/tasks/td-job/artifacts"}
	for _, resp := range []string{
		`{"status":"queued","artifacts":[{"url":"/preview.jpg"}]}`,
		`{"status":"succeeded","delivery_status":"processing","artifacts":[{"url":"/preview.jpg"}]}`,
	} {
		if _, err := parseProtocolResultManifest(t.Context(), config, a, request, "td-job", "image", manifest, []byte(resp)); !errors.Is(err, errProtocolResultNotReady) {
			t.Fatalf("preview must not be downloaded: %v", err)
		}
	}
	ready := []byte(`{"artifacts":[{"url":"/final.jpg"}]}`)
	result, err := parseProtocolResultManifest(t.Context(), config, a, request, "td-job", "image", manifest, ready)
	if err != nil || result == nil || len(result.Images) != 1 || result.Images[0].URL != "https://example.com/final.jpg" {
		t.Fatalf("failed to resolve the original artifact: %v", err)
	}
}

func TestTack2AIImageEditUsesSignedResource(t *testing.T) {
	t.Setenv("CANVAS_PUBLIC_BASE_URL", "https://canvas.example.com")
	svc := newResourceTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	registry := svc.protocolRegistry()
	ctx := withProtocolRegistry(t.Context(), registry)
	a, ok := registry.Resolve("tack2ai-image")
	if !ok {
		t.Fatal("TD image provider was not installed")
	}
	pixels := testPNG(t, 16, 16)
	const owner = "td-reference-owner"
	res, _, err := svc.storeResource(owner, "image", "mug.png", "image/png", int64(len(pixels)), 16, 16, 0, bytes.NewReader(pixels), nil, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, transport := range []string{"", "url"} {
		input := canvasGenerationInput{
			Mode: "image", Prompt: "change the cup color",
			Config:          providerConfig{Model: "muse-image", InterfaceType: a.Metadata().ID, mediaTransport: ReferenceMediaTransport{Image: transport}},
			ReferenceImages: []providerMedia{{StorageKey: "resource:" + res.ID, DataURL: "data:image/png;base64,YQ==", URL: "https://example.com/stale.png"}},
		}
		policy := providerMediaHydrationPolicyFor(ctx, input)
		if err := svc.hydrateGenerationMedia("other-user", &input, policy); err == nil {
			t.Fatal("another user was able to use the reference")
		}
		if err := svc.hydrateGenerationMedia(owner, &input, policy); err != nil {
			t.Fatal(err)
		}
		spec := tack2aiAuditCreate(t, a, protocolRequestFromInput(input))
		refs, _ := protocolBodyObject(spec.Body)["image"].([]any)
		ref := input.ReferenceImages[0]
		if len(refs) != 1 || refs[0] != ref.URL || ref.DataURL != "" || !strings.HasPrefix(ref.URL, "https://canvas.example.com/api/public/resources/") {
			t.Fatal("expected a signed URL for the stored reference")
		}
	}
}

func TestTack2AIImageTaskLifecycle(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	svc, db := newMediaRecoveryTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	coordinator, err := platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	svc.coordinator = coordinator
	contract := &tack2aiContract{Modalities: []string{"image"}, Parameters: map[string]tack2aiParameter{
		"aspect_ratio": {Values: []any{"1:1", "16:9"}, Default: "1:1"},
	}}
	contract.Inputs.Images.Max = 10
	item := tack2aiCatalogModel{ID: "muse-image", Endpoints: []string{"image-generation"}, Contract: contract}
	draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	profile, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || profile == nil || profile.Image == nil {
		t.Fatalf("invalid image profile: %v %s", err, draft.info.UnavailableReason)
	}
	var picture bytes.Buffer
	if err := jpeg.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 24, 24)), nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name      string
		polls     int32
		downloads int32
		wantError bool
	}{
		{"sync", 0, 0, false},
		{"missing-id", 0, 0, true},
		{"queued", 1, 1, false},
		{"delivery", 2, 1, false},
		{"mismatch", 1, 0, true},
		{"failed", 1, 0, true},
		{"invalid-image", 1, 1, true},
		{"resume", 2, 1, false},
		{"resume-503", 2, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var creates, polls, manifests, downloads atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.URL.Path != "/result.jpg" && (r.Header.Get("Authorization") != "Bearer fixture" || r.Header.Get("X-TD-Contract") != "td.image.v1") {
					t.Error("missing TD authentication or contract")
					w.WriteHeader(http.StatusUnauthorized)
					return
				}
				switch r.Method + " " + r.URL.Path {
				case "POST /v1/images/generations":
					var body map[string]any
					if creates.Add(1) != 1 || json.NewDecoder(r.Body).Decode(&body) != nil || body["model"] != item.ID || r.Header.Get("Idempotency-Key") == "" {
						t.Error("duplicate or invalid image submission")
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if tc.name == "sync" {
						fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, base64.StdEncoding.EncodeToString(picture.Bytes()))
						return
					}
					if tc.name == "missing-id" {
						fmt.Fprint(w, `{"status":"queued"}`)
						return
					}
					fmt.Fprint(w, `{"id":"td-job","task_id":"td-job","status":"queued","contract_version":"td.image.v1"}`)
				case "GET /v1/tasks/td-job":
					attempt := polls.Add(1)
					if attempt == 1 && tc.name == "resume" {
						fmt.Fprint(w, `{"id":"td-job","task_id":"td-job","status":"in_progress","progress":"40%","data":[{"url":"/preview.jpg"}]}`)
						return
					}
					if attempt == 1 && tc.name == "resume-503" {
						w.WriteHeader(http.StatusServiceUnavailable)
						fmt.Fprint(w, `{"error":{"message":"temporarily unavailable"}}`)
						return
					}
					if attempt == 1 && tc.name == "delivery" {
						fmt.Fprint(w, `{"id":"td-job","status":"succeeded","delivery_status":"pending","artifacts":[{"url":"/preview.jpg"}]}`)
						return
					}
					if tc.name == "mismatch" {
						fmt.Fprint(w, `{"id":"td-other","status":"succeeded","delivery_status":"ready"}`)
						return
					}
					if tc.name == "failed" {
						fmt.Fprint(w, `{"id":"td-job","task_id":"td-job","status":"failed","fail_reason":"image rejected"}`)
						return
					}
					fmt.Fprint(w, `{"id":"td-job","task_id":"td-job","status":"succeeded","delivery_status":"ready","progress":"100%"}`)
				case "GET /v1/tasks/td-job/artifacts":
					manifests.Add(1)
					fmt.Fprintf(w, `{"id":"td-job","task_id":"td-job","artifacts":[{"type":"image","mime_type":"image/jpeg","content_url":"http://%s/result.jpg"}]}`, r.Host)
				case "GET /result.jpg":
					downloads.Add(1)
					w.Header().Set("Content-Type", "image/jpeg")
					if tc.name == "invalid-image" {
						fmt.Fprint(w, "invalid image bytes")
						return
					}
					_, _ = w.Write(picture.Bytes())
				default:
					t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer upstream.Close()
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			if tc.name == "resume" || tc.name == "resume-503" {
				config := providerConfig{Model: item.ID, InterfaceType: draft.info.Protocol, BaseURL: upstream.URL + "/v1", Count: "1"}
				task := seedMediaTask(t, db, config)
				input := canvasGenerationInput{Mode: "image", Prompt: "test", Config: config, ImageCapability: profile.Image}
				input.Config.APIKey = "fixture"
				for pass := range 3 {
					stored, err := svc.repo.Task(task.ID)
					if err != nil {
						t.Fatal(err)
					}
					run := withProtocolRegistry(withProviderAnalytics(ctx, svc, *stored), svc.protocolRegistry())
					run = context.WithValue(run, mediaExecutionTaskKey{}, *stored)
					output, runErr := runImageTask(run, input)
					if pass == 2 {
						images, _ := output["images"].([]any)
						if runErr != nil || len(images) != 1 {
							t.Fatalf("resume result: %v images=%d", runErr, len(images))
						}
						break
					}
					var pending providerStatePendingError
					if !errors.As(runErr, &pending) || !pending.Detached || pending.TaskID != "td-job" || polls.Load() != int32(pass) {
						t.Fatalf("expected a detached receipt on pass %d: %v", pass, runErr)
					}
					stored, err = svc.repo.Task(task.ID)
					if err != nil || stored.ProviderRequestID != "td-job" || !svc.shouldDeferProviderTask(*stored, stored.InputJSON, runErr) {
						t.Fatalf("receipt cannot resume: %v", err)
					}
					if err := svc.pluginRuntime.reload(); err != nil {
						t.Fatal(err)
					}
				}
			} else {
				channel := model.ModelChannel{ID: "td-" + tc.name, Scope: model.ChannelScopeSystem, Enabled: true, BaseURL: upstream.URL + "/v1", APIKey: "fixture"}
				if err := db.Create(&channel).Error; err != nil {
					t.Fatal(err)
				}
				admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
				request := ChannelModelRequest{ModelKey: item.ID, Protocol: draft.info.Protocol, Capability: "image", CapabilityConfig: profile}
				result, err := svc.TestAdminChannelModel(ctx, admin, channel.ID, request)
				if tc.wantError {
					if result != nil || authStatus(err) != http.StatusBadGateway {
						t.Fatalf("invalid image task must fail the admin test: %v", err)
					}
				} else if err != nil || result == nil {
					t.Fatalf("admin image test did not finish: %v", err)
				}
			}
			if creates.Load() != 1 || polls.Load() != tc.polls || manifests.Load() != tc.downloads || downloads.Load() != tc.downloads {
				t.Fatalf("create=%d poll=%d artifacts=%d download=%d", creates.Load(), polls.Load(), manifests.Load(), downloads.Load())
			}
		})
	}
}
