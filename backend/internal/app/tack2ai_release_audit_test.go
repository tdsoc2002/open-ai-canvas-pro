package app

import (
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strconv"
	"testing"

	"yingce/backend/internal/protocol"
)

func TestTack2AIReleaseAudit(t *testing.T) {
	packagePath, catalogPath := os.Getenv("YINGCE_TD_RELEASE_AUDIT_PACKAGE"), os.Getenv("YINGCE_TD_RELEASE_AUDIT_CATALOG")
	if packagePath == "" && catalogPath == "" {
		t.Skip("set release package and catalog snapshot paths")
	}
	if packagePath == "" || catalogPath == "" {
		t.Fatal("both release package and catalog snapshot paths are required")
	}
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", t.TempDir())
	runtime, err := newPluginRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(packagePath)
	if err != nil {
		t.Fatal(err)
	}
	view, err := runtime.install(raw, "tack2ai.yingce-plugin")
	if err != nil {
		t.Fatal(err)
	}
	if view.Manifest.ID != "tack2ai" || view.Status != "enabled" {
		t.Fatalf("expected enabled Tack2AI plugin, got %s (%s)", view.Manifest.ID, view.Status)
	}
	raw, err = os.ReadFile(catalogPath)
	if err != nil {
		t.Fatal(err)
	}
	items, err := decodeTack2AIAuditSnapshot(raw)
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{pluginRuntime: runtime}
	auditTack2AIModels(t, svc, view.Manifest.Version, items)
	t.Run("with-audio-tasks", func(t *testing.T) {
		installTack2AIAudioTasks(t, runtime)
		auditTack2AIModels(t, svc, view.Manifest.Version, items)
	})
}

func decodeTack2AIAuditSnapshot(raw []byte) ([]tack2aiCatalogModel, error) {
	var snapshot struct {
		Object string                `json:"object"`
		Data   []tack2aiCatalogModel `json:"data"`
	}
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return nil, err
	}
	if snapshot.Object != "list" || len(snapshot.Data) == 0 {
		return nil, errors.New("expected a nonempty Tack2AI model catalog with object=list")
	}
	return snapshot.Data, nil
}

func TestTack2AIAuditRejectsInvalidSnapshots(t *testing.T) {
	for _, raw := range []string{
		`{"data":[{"id":"chat"}]}`,
		`{"object":"","data":[{"id":"chat"}]}`,
		`{"object":"error","data":[{"id":"chat"}]}`,
		`{"object":"list"}`,
		`{"object":"list","data":null}`,
		`{"object":"list","data":[]}`,
	} {
		if _, err := decodeTack2AIAuditSnapshot([]byte(raw)); err == nil {
			t.Errorf("accepted invalid catalog snapshot: %s", raw)
		}
	}
}

func TestTack2AIBundledProviderContracts(t *testing.T) {
	const sample = `{"object":"list","data":[
		{"id":"chat","supported_endpoint_types":["openai"],"x_td":{"modalities":["chat"],"operations":["chat"]}},
		{"id":"speech","supported_endpoint_types":["audio-speech"],"x_td":{"modalities":["audio"],"operations":["speech"],"result":{"resource":"audio"}}},
		{"id":"tier-only","supported_endpoint_types":["image-generation"],"x_td":{"modalities":["image"],"inputs":{"images":{"max":1}},"parameters":{"size":{"values":["1k","2k"],"default":"1k"}}}},
		{"id":"ratio-only","supported_endpoint_types":["image-generation"],"x_td":{"modalities":["image"],"inputs":{"images":{"max":1}},"parameters":{"aspect_ratio":{"values":["1:1","3:4"],"default":"1:1"}}}},
		{"id":"kandinsky-image-upscale","upscale":[2,4]},
		{"id":"minimax h3","supported_endpoint_types":["openai-video"],"x_td":{"contract_id":"td.video.v1","modalities":["video"],"inputs":{"images":{"max":2}},"parameters":{"mode":{"values":["text_to_video","first_last_frame"]},"duration":{"values":[5]},"ratio":{"values":["16:9","adaptive"]},"resolution":{"values":["768p"]}}}},
		{"id":"topaz-starlight2.6","supported_endpoint_types":["openai-video"],"x_td":{"contract_id":"td.video-upscale.v1","modalities":["video"],"operations":["video_upscale"],"inputs":{"videos":{"max":1}},"reference_media":{"max_video_seconds":75},"result":{"resource":"video","content_endpoint":"/v1/videos/{task_id}/content"}}},
		{"id":"seed-audio-1.0 OR","supported_endpoint_types":["audio-tasks"],"x_td":{"contract_id":"td.audio.v1","modalities":["audio"],"operations":["audio_generation"],"parameters":{"prompt":{"type":"string","required":true,"max_length":3000}},"result":{"resource":"audio","content_endpoint":"/v1/tasks/{task_id}/artifacts/{key}/content"}}}
	]}`
	items, err := decodeTack2AIAuditSnapshot([]byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	runtime := tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, runtime)
	video, ok := runtime.registrySnapshot().Resolve("tack2ai-video")
	if !ok {
		t.Fatal("bundled video provider not found")
	}
	auditTack2AIModels(t, &Service{pluginRuntime: runtime}, video.Metadata().Version, items)
}

func auditTack2AIModels(t *testing.T, service *Service, version string, items []tack2aiCatalogModel) {
	t.Helper()
	catalog := service.parseTack2AICatalog("release-audit", items)
	if len(catalog.drafts) != len(items) {
		t.Fatal("catalog must contain nonempty, unique model IDs")
	}
	imported, rejected := 0, 0
	for _, item := range items {
		t.Run(item.ID, func(t *testing.T) {
			model := catalog.drafts[item.ID]
			if reason := tack2aiExpectedRejection(service.protocolRegistry(), version, item); reason != "" {
				if model.info.UnavailableReason != reason || model.config != "" || model.info.Fingerprint != "" {
					t.Fatalf("expected rejection %q, got %#v", reason, model.info)
				}
				rejected++
				t.Logf("expected rejection: %s", reason)
				return
			}
			if model.info.UnavailableReason != "" {
				t.Fatal(model.info.UnavailableReason)
			}
			if model.info.Fingerprint == "" {
				t.Fatal("missing import fingerprint")
			}
			config, err := DecodeModelCapabilityConfig(model.config)
			if err != nil || config == nil {
				t.Fatalf("invalid capability: %v", err)
			}
			adapter, ok := service.protocolRegistry().Resolve(model.info.Protocol)
			if !ok {
				t.Fatal("plugin adapter not found")
			}
			imported++
			input := canvasGenerationInput{
				Mode: model.info.Capability, Prompt: "A red object",
				Config: providerConfig{Model: item.ID, InterfaceType: model.info.Protocol, ChannelID: "release-audit", CapabilityConfig: config},
			}
			if config.Text != nil || config.Audio != nil {
				if config.Audio != nil {
					input.Config.AudioVoice = config.Audio.VoiceDefault
					input.Config.AudioFormat = config.Audio.FormatDefault
				}
				spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
				body := protocolBodyObject(spec.Body)
				if model.info.Protocol == tack2aiAudioTaskProtocol {
					if spec.Path != "/v1/audio/tasks" || spec.Headers["X-TD-Contract"] != "td.audio.v1" || body["prompt"] != input.Prompt || body["mode"] != "audio_generation" {
						t.Fatalf("unexpected asynchronous audio request: %s %#v", spec.Path, body)
					}
					return
				}
				if config.Text != nil && (spec.Path != "/v1/chat/completions" || body["messages"] == nil) ||
					config.Audio != nil && (spec.Path != "/v1/audio/speech" || body["input"] != input.Prompt) {
					t.Fatalf("unexpected %s request: %s %#v", model.info.Protocol, spec.Path, body)
				}
				return
			}
			if config.Image != nil {
				auditTack2AIImage(t, adapter, input, item)
				return
			}
			auditTack2AIVideo(t, adapter, input, version)
		})
	}
	if imported == 0 {
		t.Fatal("catalog did not exercise any supported models")
	}
	t.Logf("Tack2AI %s: imported %d, expected rejections %d, total %d", version, imported, rejected, len(items))
}

func auditTack2AIImage(t *testing.T, adapter protocol.Adapter, input canvasGenerationInput, item tack2aiCatalogModel) {
	t.Helper()
	image := input.Config.CapabilityConfig.Image
	if input.Config.InterfaceType == tack2aiImageUpscaleProtocol {
		if image.Processing != imageUpscaleOperation || len(item.Upscale) == 0 || image.References.MaxImages != 1 {
			t.Fatalf("invalid image upscale capability: %#v", image)
		}
		const source = "https://example.com/source.png"
		input.ReferenceImages = []providerMedia{{URL: source}}
		for _, multiple := range item.Upscale {
			input.Config.ImageParameters = map[string]any{"multiple": multiple}
			if err := applyImageParameterValues(&input.Config, image); err != nil {
				t.Fatal(err)
			}
			spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
			body := protocolBodyObject(spec.Body)
			if spec.Path != "/v1/tools/tasks" || body["image_url"] != source || body["multiple"] != multiple {
				t.Fatalf("unexpected Kandinsky request: %#v", body)
			}
		}
		return
	}
	if err := applyImageParameterValues(&input.Config, image); err != nil {
		t.Fatal(err)
	}
	request := protocolRequestFromInput(input)
	spec := tack2aiAuditCreate(t, adapter, request)
	if spec.Path != "/v1/images/generations" || item.Contract == nil {
		t.Fatalf("unexpected image contract: %s", spec.Path)
	}
	body := protocolBodyObject(spec.Body)
	for _, field := range []string{"size", "aspect_ratio"} {
		if want, ok := item.Contract.Parameters[field].Default.(string); ok && want != "" && body[field] != want {
			t.Errorf("%s = %v, want %s", field, body[field], want)
		}
	}
	if image.References.MaxImages > 0 {
		request.Images = []protocol.MediaReference{{URL: "https://example.com/image.png"}}
		edit := tack2aiAuditCreate(t, adapter, request)
		editBody := protocolBodyObject(edit.Body)
		var hasImage bool
		switch edit.ContentType {
		case "application/json":
			images, _ := editBody["image"].([]any)
			hasImage = len(images) == 1 && images[0] == request.Images[0].URL
		case "multipart/form-data":
			hasImage = len(edit.Files) == 1 && edit.Files[0].Name == "image" && edit.Files[0].Reference.URL == request.Images[0].URL
		}
		if edit.Path != "/v1/images/edits" || !hasImage || editBody["size"] != body["size"] || editBody["aspect_ratio"] != body["aspect_ratio"] {
			t.Fatalf("unexpected image edit request: %#v", edit)
		}
	}
}

func auditTack2AIVideo(t *testing.T, adapter protocol.Adapter, input canvasGenerationInput, version string) {
	t.Helper()
	video := input.Config.CapabilityConfig.Video
	if video == nil {
		t.Fatalf("unrecognized capability for %s", input.Config.InterfaceType)
	}
	input.VideoCapability = video
	if input.Config.InterfaceType == tack2aiTopazProtocol {
		if video.Processing == nil || video.Processing.MaxSourceSeconds < 1 || video.References.MaxVideos != 1 {
			t.Fatalf("invalid video processing capability: %#v", video)
		}
		const source = "https://example.com/source.mp4"
		input.ReferenceVideos = []providerMedia{{URL: source}}
		spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
		media, _ := protocolBodyObject(protocolBodyObject(spec.Body)["input"])["media"].([]any)
		if spec.Path != "/v1/videos" || spec.Headers["X-TD-Contract"] != "td.video-upscale.v1" ||
			len(media) != 1 || protocolBodyObject(media[0])["type"] != "reference_video" || protocolBodyObject(media[0])["url"] != source {
			t.Fatalf("unexpected Topaz request: %#v", spec.Body)
		}
		return
	}
	if video.Tack2AI == nil || input.Config.InterfaceType != "tack2ai-video" {
		t.Fatalf("missing video contract for %s", input.Config.InterfaceType)
	}
	input.Config.Size, input.Config.VQuality = video.DefaultRatio, video.DefaultResolution
	input.Config.VideoSeconds = strconv.Itoa(video.Duration.Default)
	input.Config.VideoGenerateAudio = strconv.FormatBool(video.GenerateAudio.Supported)
	input.Config.VideoWatermark = strconv.FormatBool(video.Watermark.Supported)
	if err := validateVideoTask(video, input); err != nil {
		t.Fatal(err)
	}
	spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
	fields := video.Tack2AI.OutputParameters
	if (fields != nil) != tack2aiCatalogVideoOutputs(adapter.Metadata()) || version == "1.1.5" && fields == nil {
		t.Fatal("video output mappings do not match the installed plugin")
	}
	body := protocolBodyObject(spec.Body)
	if body["mode"] != "text_to_video" || body["duration"] != video.Duration.Default {
		t.Fatalf("unexpected default video request: %#v", body)
	}
	parameters, _ := body["parameters"].(map[string]any)
	if fields == nil {
		if video.GenerateAudio.Supported || video.Watermark.Supported {
			t.Fatal("exposed video switches without a declared output mapping")
		}
		fields = &tack2aiVideoOutputParameters{}
	}
	for _, field := range []string{fields.Audio, fields.Watermark} {
		if field != "" && parameters[field] != true {
			t.Errorf("enabled %s = %v", field, parameters[field])
		}
	}
	aliases := []string{"generate_audio", "audio", "watermark", "aigc_watermark"}
	legacy := make(map[string]any, len(aliases))
	if video.Tack2AI.OutputParameters != nil {
		for _, field := range aliases {
			legacy[field] = true
		}
	}
	input.Config.VideoGenerateAudio, input.Config.VideoWatermark = "false", "false"
	input.Metadata = map[string]any{"providerOptions": map[string]any{"tack2ai-video": map[string]any{"metadata": legacy}}}
	spec = tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
	parameters = protocolBodyObject(protocolBodyObject(spec.Body)["parameters"])
	for _, field := range aliases {
		got, present := parameters[field]
		if field == fields.Audio || field == fields.Watermark {
			if got != false {
				t.Errorf("disabled %s = %v, want false", field, got)
			}
		} else if present {
			t.Errorf("undeclared %s = %v, want omitted", field, got)
		}
	}
	switch input.Config.Model {
	case "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "minimax h3":
		input.Config.Size = "16:9"
		input.ReferenceImages = []providerMedia{{URL: "https://example.com/first.png", Role: "first_frame"}, {URL: "https://example.com/last.png", Role: "last_frame"}}
		request := protocolRequestFromInput(input)
		spec := tack2aiAuditCreate(t, adapter, request)
		if got := protocolBodyObject(spec.Body)["ratio"]; got != "adaptive" {
			t.Fatalf("frame mode ratio = %v", got)
		}
	}
	if _, declared := adapter.Metadata().VideoDrafts[input.Config.Model]; declared != (video.Draft != nil) {
		t.Fatal("draft capability does not match the installed plugin")
	}
	if input.Config.Model == "doubao-seedance-2-5-260628" && (version == "1.1.5" || video.Draft != nil) {
		if video.Draft == nil || video.Draft.Resolution != "480p" {
			t.Fatalf("draft profile = %#v", video.Draft)
		}
		request := protocolRequestFromInput(input)
		request.VideoDraft = &protocol.VideoDraftRequest{Create: true}
		request.Resolution = "480p"
		spec := tack2aiAuditCreate(t, adapter, request)
		if got := protocolBodyObject(protocolBodyObject(spec.Body)["parameters"])["draft"]; got != true {
			t.Fatalf("draft = %v", got)
		}
		request.Inputs, request.Images, request.Prompt = nil, nil, ""
		request.Resolution, request.Duration = "1080p", 0
		request.GenerateAudio, request.Watermark = false, false
		request.VideoDraft = &protocol.VideoDraftRequest{TaskID: "draft-task"}
		spec = tack2aiAuditCreate(t, adapter, request)
		body := protocolBodyObject(spec.Body)
		if len(body) != 3 || body["draft_task_id"] != "draft-task" || body["resolution"] != "1080p" {
			t.Fatalf("finalize body = %#v", body)
		}
	}
}

func tack2aiExpectedRejection(registry *protocol.Registry, version string, item tack2aiCatalogModel) string {
	c := item.Contract
	if c == nil {
		return ""
	}
	if _, installed := registry.Resolve(tack2aiAudioTaskProtocol); !installed && c.ContractID == "td.audio.v1" &&
		slices.Contains(item.Endpoints, "audio-tasks") && slices.Contains(c.Operations, "audio_generation") {
		return "源点动力插件协议尚未安装或启用"
	}
	if version == "1.1.5" && item.ID == tack2aiTopazModel && c.ContractID == "td.video-upscale.v1" {
		return "源点动力插件协议尚未安装或启用"
	}
	return ""
}

func tack2aiAuditCreate(t *testing.T, adapter protocol.Adapter, request protocol.GenerationRequest) protocol.RequestSpec {
	t.Helper()
	request.Extra["idempotencyKey"] = "release-audit"
	spec, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
	if err != nil {
		t.Fatal(err)
	}
	if spec.Method != "POST" || protocolBodyObject(spec.Body)["model"] != request.Model {
		t.Fatalf("unexpected create request: %s %s %#v", spec.Method, spec.Path, spec.Body)
	}
	if adapter.Metadata().ID == "tack2ai-video" {
		if err := applyTack2AIVideoV1Contract(&spec, request, isTack2AIH3(adapter.Metadata().ID, request.Model), false); err != nil {
			t.Fatal(err)
		}
		if spec.Headers["X-TD-Contract"] != "td.video.v1" {
			t.Fatal("missing system-channel video contract header")
		}
	}
	return spec
}
