package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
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

func tack2aiTestMP3(t *testing.T) []byte {
	t.Helper()
	requireFFmpegTools(t)
	data, err := exec.Command("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "0.2", "-f", "mp3", "pipe:1").Output()
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestTack2AIAudioTaskAdminTest(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	data := tack2aiTestMP3(t)
	svc, db := newMediaRecoveryTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, svc.pluginRuntime)
	var err error
	svc.coordinator, err = platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/audio/tasks":
			calls.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if body["model"] != "models/td-voice" || body["format"] != "mp3" || body["voice"] != nil || body["speech_rate"] != nil {
				t.Errorf("unexpected admin test defaults: %v", body)
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"task_id":"test-clip","status":"succeeded","delivery_status":"ready","artifacts":[{"content_url":"/clip"}]}`)
		case "GET /clip":
			w.Header().Set("Content-Type", "audio/mpeg")
			if calls.Load() == 1 {
				fmt.Fprint(w, "ID3mock-audio-fixture")
				return
			}
			_, _ = w.Write(data)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	channel := model.ModelChannel{ID: "td", Scope: model.ChannelScopeSystem, BaseURL: server.URL, APIKey: "fixture"}
	item := model.ChannelModel{ID: "saved", ChannelID: channel.ID, ModelKey: "voice", ProviderModelKey: "models/td-voice", Capability: "audio", Protocol: tack2aiAudioTaskProtocol, CapabilityConfigJSON: `{"version":1,"audio":{"formats":["mp3"],"formatDefault":"mp3"}}`}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&item).Error; err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	req := ChannelModelRequest{ModelKey: item.ModelKey, ProviderModelKey: "different", Capability: item.Capability, Protocol: tack2aiAudioTaskProtocol}
	if _, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err == nil || calls.Load() != 0 {
		t.Fatal("saved defaults applied to a different provider model")
	}
	req.ProviderModelKey = item.ProviderModelKey
	if result, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); result != nil || authStatus(err) != http.StatusBadGateway || calls.Load() != 1 {
		t.Errorf("undecodable audio should fail an admin test after one request: %v", err)
	}
	if _, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err != nil || calls.Load() != 2 {
		t.Errorf("saved profile admin test: %v", err)
	}
	req.CapabilityConfig = &ModelCapabilityConfig{Audio: &AudioCapabilityConfig{FormatDefault: "mp3"}}
	if _, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err != nil || calls.Load() != 3 {
		t.Errorf("explicit profile admin test: %v", err)
	}
	var count int64
	if err := db.Model(&model.ApiCallLog{}).Where("operation = ? AND request_kind = ? AND provider_request_id = ?", "admin_model_test", "create", "test-clip").Count(&count).Error; err != nil || count != 3 {
		t.Fatalf("expected three admin receipts, got %d: %v", count, err)
	}
	for _, row := range []any{&model.Task{}, &model.BillingOrder{}} {
		if err := db.Model(row).Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("admin model test wrote %T: count=%d err=%v", row, count, err)
		}
	}
}

func TestTack2AIAudioTaskContract(t *testing.T) {
	allowLoopbackProviderTest(t)
	runtime := tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, runtime)
	svc := &Service{pluginRuntime: runtime}
	const source = `{"id":"future audio","supported_endpoint_types":["audio-tasks"],"x_td":{"contract_id":"td.audio.v1","modalities":["audio"],"operations":["audio_generation"],"inputs":{"audios":{"max":3},"images":{"max":1}},"reference_media":{"maxTotalItems":3},"parameters":{"prompt":{"type":"string","required":true,"max_length":3000},"speech_rate":{"type":"integer","min":-50,"max":100},"format":{"values":["wav","mp3"]}},"result":{"resource":"audio","content_endpoint":"/v1/tasks/{task_id}/artifacts/{key}/content"}}}`
	var item tack2aiCatalogModel
	if err := json.Unmarshal([]byte(source), &item); err != nil {
		t.Fatal(err)
	}
	draft := svc.parseTack2AICatalog("system", []tack2aiCatalogModel{item}).drafts[item.ID]
	profile, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || profile == nil || profile.Audio == nil || draft.info.Protocol != tack2aiAudioTaskProtocol {
		t.Fatalf("missing audio spec: %#v %v", draft.info, err)
	}
	cfg := profile.Audio
	if cfg.MaxInputChars != 3000 || cfg.ReferenceEncoding != "audio-tasks" || cfg.MaxAudios != 3 || cfg.MaxImages != 1 || cfg.MaxReferences != 3 || !cfg.SpeedSupported || *cfg.SpeedMin != 0.5 || *cfg.SpeedMax != 2 {
		t.Fatalf("incorrect limits %#v", cfg)
	}
	ctx := withProtocolRegistry(t.Context(), runtime.registrySnapshot())
	adapter, _ := runtime.registrySnapshot().Resolve(tack2aiAudioTaskProtocol)
	// 渠道完成合成后仍可能归档失败。该回执不能被顶层 succeeded 覆盖。
	failure := []byte(`{"task_id":"job-1","status":"succeeded","delivery_status":"failed","error":{"code":"generation_archive_failed","message":"未交付音频"}}`)
	state, err := adapter.ParsePoll(ctx, protocol.PollContext{TaskID: "job-1"}, failure)
	if err != nil || state.Status != protocol.StatusFailed || state.Message != "未交付音频" {
		t.Fatalf("unexpected archive failure state: %#v, %v", state, err)
	}
	data := tack2aiTestMP3(t)
	var sequence []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sequence = append(sequence, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/audio/tasks":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if r.Method != "POST" || r.Header.Get("X-TD-Contract") != "td.audio.v1" || r.Header.Get("Idempotency-Key") == "" || body["prompt"] != "清晨" || body["model"] != item.ID || body["mode"] != "audio_generation" || body["format"] != "mp3" || body["speech_rate"] != float64(15) || body["voice"] != nil || body["input"] != nil || body["images"] != nil {
				t.Errorf("wrong create payload: %#v", body)
			}
			fmt.Fprint(w, `{"task_id":"job-1","status":"queued"}`)
		case "/v1/tasks/job-1":
			fmt.Fprint(w, `{"task_id":"job-1","status":"succeeded"}`)
		case "/v1/tasks/job-1/artifacts":
			fmt.Fprint(w, `{"task_id":"job-1","artifacts":[{"expired":true,"content_url":"/old"},{"mime_type":"audio/mpeg","content_url":"/v1/tasks/job-1/artifacts/clip/content"}]}`)
		case "/v1/tasks/job-1/artifacts/clip/content":
			if r.Header.Get("Authorization") != "Bearer test-only-key" {
				t.Error("missing media authentication")
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(data)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	input := canvasGenerationInput{Mode: "audio", Prompt: "清晨", Config: providerConfig{Model: item.ID, InterfaceType: tack2aiAudioTaskProtocol, BaseURL: server.URL, APIKey: "test-only-key", AudioSpeed: "1.15", AudioFormat: "mp3", CapabilityConfig: profile}}
	if err := prepareTack2AIAudioInput(&input); err != nil {
		t.Fatal(err)
	}
	output, err := runProtocolAdapterTaskWithPolicy(ctx, input, adapter, fastVideoPollPolicy())
	if err != nil || output["audio"] == nil || len(sequence) != 4 {
		t.Fatalf("requests=%v audio=%v err=%v", sequence, output["audio"] != nil, err)
	}
	input.Config.AudioVoice = "alloy"
	if err := prepareTack2AIAudioInput(&input); err == nil {
		t.Fatal("unexpected voice accepted")
	}
	input.Config.AudioVoice = ""
	input.ReferenceImages = []providerMedia{{URL: "https://example.com/ref.png"}}
	input.ReferenceAudios = []providerMedia{{URL: "https://example.com/ref.mp3"}}
	if err := prepareTack2AIAudioInput(&input); err == nil {
		t.Fatal("mixed references accepted")
	}
}

func TestTack2AIAudioTaskFormatAdmission(t *testing.T) {
	formats := []string{"mp3", "ogg_opus", "pcm", "wav"}
	raw := &ModelCapabilityConfig{Audio: &AudioCapabilityConfig{Formats: slices.Clone(formats), FormatDefault: "wav"}}
	config, err := NormalizeModelCapabilityConfig("audio", tack2aiAudioTaskProtocol, raw)
	if err != nil || !slices.Equal(config.Audio.Formats, []string{"mp3", "ogg_opus", "wav"}) || !slices.Equal(raw.Audio.Formats, formats) {
		t.Fatalf("unexpected available formats or mutated source: %#v %v", config, err)
	}
	for _, profile := range []*ModelCapabilityConfig{raw, config, {Audio: &AudioCapabilityConfig{}}} {
		input := canvasGenerationInput{Mode: "audio", Config: providerConfig{InterfaceType: tack2aiAudioTaskProtocol, AudioFormat: " PCM ", CapabilityConfig: profile}}
		if err := prepareTack2AIAudioInput(&input); err == nil {
			t.Fatal("accepted headerless audio before submission")
		}
	}
	for _, audio := range []*AudioCapabilityConfig{{Formats: []string{"pcm"}}, {Formats: formats, FormatDefault: "pcm"}} {
		if _, err := NormalizeModelCapabilityConfig("audio", tack2aiAudioTaskProtocol, &ModelCapabilityConfig{Audio: audio}); err == nil {
			t.Fatal("unplayable format was exposed as a default")
		}
	}
	original, err := NormalizeModelCapabilityConfig("audio", tack2aiAudioProtocol, raw)
	if err != nil || !slices.Equal(original.Audio.Formats, formats) {
		t.Fatal("synchronous speech capabilities changed")
	}
}

func TestTack2AIAudioTaskRefreshesArtifactManifest(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	data := tack2aiTestMP3(t)
	svc, db := newMediaRecoveryTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, svc.pluginRuntime)
	var err error
	svc.coordinator, err = platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	var creates, polls, manifests, stale, fresh atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "POST /v1/audio/tasks":
			fmt.Fprintf(w, `{"task_id":"td-clip-%d","id":"request-id","status":"queued"}`, creates.Add(1))
		case "GET /v1/tasks/td-clip-1":
			if polls.Add(1) == 1 {
				fmt.Fprint(w, `{"task_id":"td-clip-1","status":"succeeded","delivery_status":"processing","artifacts":[{"content_url":"/preview"}]}`)
				return
			}
			fmt.Fprint(w, `{"task_id":"td-clip-1","status":"succeeded","delivery_status":"ready"}`)
		case "GET /v1/tasks/td-clip-2":
			fmt.Fprint(w, `{"task_id":"td-clip-2","status":"succeeded","delivery_status":"failed","fail_reason":"delivery failed"}`)
		case "GET /v1/tasks/td-clip-1/artifacts":
			fmt.Fprintf(w, `{"task_id":"td-clip-1","artifacts":[{"content_url":"/audio?attempt=%d"}]}`, manifests.Add(1))
		case "GET /audio":
			if r.URL.Query().Get("attempt") == "1" {
				stale.Add(1)
				w.WriteHeader(http.StatusForbidden)
				return
			}
			fresh.Add(1)
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write(data)
		default:
			t.Errorf("unexpected resubmission or status poll: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	registry := svc.protocolRegistry()
	config := providerConfig{BaseURL: server.URL, InterfaceType: tack2aiAudioTaskProtocol, Model: "audio", registry: registry, CapabilityConfig: &ModelCapabilityConfig{Audio: &AudioCapabilityConfig{FormatDefault: "mp3"}}}
	input := canvasGenerationInput{Mode: "audio", Config: config, Prompt: "test"}
	if err := prepareTack2AIAudioInput(&input); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := registry.Resolve(tack2aiAudioTaskProtocol)
	for i, want := range []model.ApiCallStatus{model.ApiCallStatusSucceeded, model.ApiCallStatusFailed} {
		task := seedMediaTask(t, db, config)
		task.Type, task.InputJSON = "canvas_audio", string(raw)
		if err := db.Save(task).Error; err != nil {
			t.Fatal(err)
		}
		ctx := context.WithValue(withProviderAnalytics(t.Context(), svc, *task), mediaExecutionTaskKey{}, *task)
		result, runErr := runProtocolAdapterTaskWithPolicy(ctx, input, a, fastVideoPollPolicy())
		id := fmt.Sprintf("td-clip-%d", i+1)
		stored, err := svc.repo.Task(task.ID)
		if err != nil || stored.ProviderRequestID != id {
			t.Fatalf("missing accepted task ID %s: %v", id, err)
		}
		var root model.ApiCallLog
		if err := db.Where("task_id = ? AND request_kind = ?", task.ID, "create").First(&root).Error; err != nil || root.ProviderRequestID != id || root.Status != want || !root.Billable {
			t.Fatalf("wrong receipt %s: status=%s err=%v", id, root.Status, err)
		}
		if i == 0 {
			if runErr != nil || result["audio"] == nil || root.PollCount != 2 {
				t.Fatalf("missing audio after manifest refresh: %v", runErr)
			}
		} else {
			var failure providerTaskTerminalError
			if result != nil || !errors.As(runErr, &failure) || failure.TaskID != id || failure.Status != protocol.StatusFailed || root.PollCount != 1 {
				t.Fatalf("delivery failure ignored: %v", runErr)
			}
		}
	}
	if creates.Load() != 2 || manifests.Load() != 2 || stale.Load() != 1 || fresh.Load() != 1 {
		t.Fatalf("creates=%d manifests=%d stale=%d fresh=%d", creates.Load(), manifests.Load(), stale.Load(), fresh.Load())
	}
	var rows []model.Resource
	if err := db.Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].DurationMs <= 0 {
		t.Fatalf("expected one measured audio, rows=%d err=%v", len(rows), err)
	}
}

func TestTack2AIAudioTaskRejectsUndecodableArchive(t *testing.T) {
	requireFFmpegTools(t)
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(make([]byte, 8192))
	}))
	defer server.Close()
	config := providerConfig{InterfaceType: tack2aiAudioTaskProtocol, BaseURL: server.URL, AudioFormat: "mp3"}
	input, err := json.Marshal(canvasGenerationInput{Mode: "audio", Config: config, Prompt: "test"})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	task := model.Task{ID: newID(), UserID: "media-user", Type: "canvas_audio", Status: model.TaskStatusRunning, InputJSON: string(input), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1, CreatedAt: time.Now()}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, task), mediaExecutionTaskKey{}, task)
	result, handled, err := recoverProtocolMedia(ctx, config, "audio", []protocol.MediaReference{{URL: server.URL + "/audio", MIMEType: "audio/mpeg"}})
	var failure *AppError
	if !handled || result != nil || !errors.As(err, &failure) || failure.Reason != "audio_duration_unverified" {
		t.Fatalf("invalid audio was not blocked before delivery: handled=%t result=%v err=%v", handled, result, err)
	}
	var count int64
	if err := db.Model(&model.Resource{}).Where("user_id = ?", task.UserID).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("unplayable audio registered as a resource: count=%d err=%v", count, err)
	}
}

func TestTack2AIAudioGenerationModeLimits(t *testing.T) {
	var contract tack2aiContract
	const raw = `{"parameters":{"prompt":{"type":"string"}},"inputs":{"images":{"max":1},"audios":{"max":3}},"reference_media":{"maxTotalItems":3,"modeOverrides":{"audio_generation":{"maxTotalItems":1,"maxItemsByType":{"image":0,"audio":1}}}}}`
	if err := json.Unmarshal([]byte(raw), &contract); err != nil {
		t.Fatal(err)
	}
	cfg, err := tack2aiAudioTaskConfig(&contract)
	if err != nil || cfg.MaxImages != 0 || cfg.MaxAudios != 1 || cfg.MaxReferences != 1 {
		t.Fatalf("wrong generation mode limits: %+v, %v", cfg, err)
	}
	if err := validateTack2AIAudioCapability(cfg, tack2aiAudioProtocol); err == nil {
		t.Fatal("async reference contract accepted for speech")
	}
	if _, err := NormalizeModelCapabilityConfigForModel("audio", tack2aiAudioTaskProtocol, "model", nil); err == nil {
		t.Fatal("missing task capabilities accepted")
	}
}
