package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

const tack2aiNewModels = `{"object":"list","contract_version":"1","data":[
  {"id":"models/Brand New Image","supported_endpoint_types":["image-generation"],"x_td":{"modalities":["image"],"capability_revision":"image-r1","parameters":{"size":{"semantic_id":"image.size.dimensions","values":["1024x1024","1024x1536","auto"],"default":"1024x1024"},"quality":{"values":["low","high"],"required":true},"n":{"min":1,"max":2}},"inputs":{"images":{"max":3}},"result":{"resource":"image"}}},
  {"id":"future-tier-image","supported_endpoint_types":["image-generation"],"x_td":{"modalities":["image"],"parameters":{"size":{"semantic_id":"image.size.tier_with_ratio","values":["1K","2K"],"default":"2K"},"aspect_ratio":{"values":["16:9","9:16"]}},"result":{"resource":"image"}}},
  {"id":"future-movie","supported_endpoint_types":["openai-video"],"x_td":{"modalities":["video"],"inputs":{"images":{"max":10},"videos":{"max":2},"audios":{"max":1}},"parameters":{"duration":{"min":4,"max":8,"default":5},"resolution":{"values":["480P","720P"]},"ratio":{"values":["16:9","9:16"]},"mode":{"values":["text_to_video","first_last_frame","multi_ref"]},"input":{"properties":{"media":{"items":{"required":["type","url"]}}}}},"result":{"resource":"video","content_endpoint":"/v1/videos/{id}/content"}}},
  {"id":"future-speech","supported_endpoint_types":["openai"],"x_td":{"modalities":["audio"],"operations":["speech"],"inputs":{"audios":{"max":2}},"parameters":{"input":{"max_length":2048},"voice":{"values":["speaker-x"]},"response_format":{"values":["wav"]}},"reference_media":{"maxTotalItems":2},"result":{"resource":"audio"}}},
  {"id":"future-chat","supported_endpoint_types":["openai"],"x_td":{"modalities":["chat"],"operations":["chat"],"parameters":{"max_tokens":{"max":8192}},"result":{"resource":"json"}}},
  {"id":"not-speech","supported_endpoint_types":["openai"],"x_td":{"modalities":["audio"],"operations":["transcription"],"result":{"resource":"json"}}},
  {"id":"needs-dynamic-parameters","supported_endpoint_types":["openai-video"],"x_td":{"modalities":["video"],"parameters":{"parameters":{"required":true,"properties":{"id":{"required":true}}}}}}
]}`

func TestTack2AICatalogTargetIsLimitedToOfficialOpenAIOrigin(t *testing.T) {
	for _, base := range []string{"https://ai.tack2ai.cn", "https://AI.TACK2AI.CN:443/v1/"} {
		if got := tack2aiCatalogTarget(base, "openai"); got != "https://ai.tack2ai.cn/v1/catalog/models" {
			t.Errorf("target for %q = %q", base, got)
		}
	}
	for _, base := range []string{"https://ai.tack2ai.cn.attacker.example", "http://ai.tack2ai.cn", "https://ai.tack2ai.cn:8443", "https://ai.tack2ai.cn/v1?key=no", "https://user@ai.tack2ai.cn", "https://ai.tack2ai.cn/proxy"} {
		if got := tack2aiCatalogTarget(base, "openai"); got != "" {
			t.Errorf("unexpected target for %q: %q", base, got)
		}
	}
	if tack2aiCatalogTarget("https://ai.tack2ai.cn", "gemini") != "" {
		t.Fatal("Gemini channel selected source-specific catalog")
	}
}

func TestTack2AICatalogUsesMatchingDraftPlugin(t *testing.T) {
	var item tack2aiCatalogModel
	if err := json.Unmarshal([]byte(`{
		"id":"doubao-seedance-2-5-260628","supported_endpoint_types":["openai-video"],
		"x_td":{"contract_id":"td.video.v1","modalities":["video"],"inputs":{"images":{"max":2},"videos":{"max":1}},"parameters":{
			"mode":{"values":["text_to_video","image_to_video","first_last_frame","multi_ref"]},"duration":{"min":4,"max":30},
			"resolution":{"values":["480p","720p","1080p","4k"]},"ratio":{"values":["adaptive","1:1"]},
			"parameters":{"properties":{"draft":{"type":"boolean"},"generate_audio":{"type":"boolean","default":true},"watermark":{"type":"boolean"},
				"omni_reference_task_type":{"type":"string","values":["auto","reference","edit","extend"]}}}
		}}
	}`), &item); err != nil {
		t.Fatal(err)
	}
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	preview := func(expected string) tack2aiCatalogDraft {
		t.Helper()
		draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
		if draft.info.Protocol != expected || draft.info.UnavailableReason != "" {
			t.Fatalf("expected %s, got %#v", expected, draft.info)
		}
		return draft
	}
	legacy := preview("tack2ai-video")
	filename := tack2aiSeedanceTDProtocol + ".yingce-plugin"
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", filename))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.pluginRuntime.install(data, filename); err != nil {
		t.Fatal(err)
	}
	draft := preview(tack2aiSeedanceTDProtocol)
	if draft.info.Fingerprint == legacy.info.Fingerprint {
		t.Fatal("changing the active plugin did not invalidate the catalog preview")
	}
	config, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || config == nil || config.Video == nil {
		t.Fatalf("invalid video profile: %v", err)
	}
	video := config.Video
	if video.Draft == nil || video.Draft.Resolution != "480p" || strings.Join(video.Draft.FinalResolutions, ",") != "1080p,4k" ||
		!video.GenerateAudio.Supported || !video.GenerateAudio.Default || !video.Watermark.Supported {
		t.Fatalf("lost draft or output options: %+v", video)
	}
	adapter, ok := svc.protocolRegistry().Resolve(tack2aiSeedanceTDProtocol)
	if !ok {
		t.Fatal("TD plugin missing")
	}
	for _, tc := range []struct{ operation, mode string }{{"first_last_frame", "first_last_frame"}, {"extend", "multi_ref"}} {
		t.Run(tc.operation, func(t *testing.T) {
			input := canvasGenerationInput{
				Mode: "video", Prompt: "海边", VideoCapability: video,
				Config:   providerConfig{Model: item.ID, InterfaceType: tack2aiSeedanceTDProtocol, VQuality: "480p", VideoSeconds: "5"},
				Metadata: map[string]any{"videoOperation": tc.operation},
			}
			if tc.operation == "first_last_frame" {
				input.ReferenceImages = []providerMedia{{URL: "https://example.com/a.jpg"}, {URL: "https://example.com/b.jpg"}}
			} else {
				input.ReferenceVideos = []providerMedia{{URL: "https://example.com/clip.mp4"}}
			}
			if err := validateVideoDraftTask(video, input, true); err != nil {
				t.Fatal(err)
			}
			request := protocolRequestFromInput(input)
			request.VideoDraft = &protocol.VideoDraftRequest{Create: true}
			body := protocolBodyObject(tack2aiAuditCreate(t, adapter, request).Body)
			parameters := protocolBodyObject(body["parameters"])
			if body["mode"] != tc.mode || parameters["draft"] != true || tc.operation == "extend" && parameters["omni_reference_task_type"] != "extend" {
				t.Fatalf("unexpected draft request: %#v", body)
			}
		})
	}
	if err := json.Unmarshal([]byte(`[{"when":{"parameter":"mode","equals":"multi_ref"},
		"parameters":{"omni_reference_task_type":{"values":["auto","edit","reference"]}}}]`), &item.Contract.Conditions); err != nil {
		t.Fatal(err)
	}
	limited, err := DecodeModelCapabilityConfig(preview(tack2aiSeedanceTDProtocol).config)
	if err != nil || limited == nil || limited.Video == nil || slices.Contains(limited.Video.Operations, "extend") {
		t.Fatalf("multi_ref limits ignored: %+v, %v", limited, err)
	}
	item.Contract.Conditions = nil
	originalID := item.ID
	item.ID = "another-video"
	preview("tack2ai-video")
	item.ID = originalID
	options := item.Contract.Parameters["parameters"].Properties
	toggle := options["draft"]
	delete(options, "draft")
	preview("tack2ai-video")
	toggle.Values = []any{false}
	options["draft"] = toggle
	preview("tack2ai-video")
	toggle.Values = nil
	options["draft"] = toggle
	if _, err := svc.pluginRuntime.setEnabled(tack2aiSeedanceTDProtocol, false); err != nil {
		t.Fatal(err)
	}
	if disabled := preview("tack2ai-video"); disabled.info.Fingerprint != legacy.info.Fingerprint {
		t.Fatal("disabling TD did not restore the generic plugin profile")
	}
}

func TestTack2AICatalogImportsTopazAsVideoProcessing(t *testing.T) {
	var item tack2aiCatalogModel
	if err := json.Unmarshal([]byte(`{
		"id":"topaz-starlight2.6","supported_endpoint_types":["openai-video"],
		"x_td":{"contract_id":"td.video-upscale.v1","modalities":["video"],"operations":["video_upscale"],
			"inputs":{"videos":{"max":1}},"reference_media":{"max_video_seconds":75},
			"result":{"resource":"video","content_endpoint":"/v1/videos/{task_id}/content"}}
	}`), &item); err != nil {
		t.Fatal(err)
	}
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	if draft.info.Protocol != tack2aiTopazProtocol || draft.info.Fingerprint == "" || draft.info.UnavailableReason != "" {
		t.Fatalf("unexpected Topaz draft: %#v", draft.info)
	}
	config, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil {
		t.Fatal(err)
	}
	if video := config.Video; video == nil || video.Processing == nil || video.Processing.MaxSourceSeconds != 75 ||
		video.DefaultOperation != VideoProcessingOperationEnhance || video.References.MaxVideos != 1 || len(video.Resolutions) != 0 {
		t.Fatalf("unexpected Topaz capability: %#v", video)
	}
}

func TestTack2AICatalogImageProfilesBuildTheDeclaredWireShape(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	var payload struct{ Data []tack2aiCatalogModel }
	if err := json.Unmarshal([]byte(tack2aiNewModels), &payload); err != nil {
		t.Fatal(err)
	}
	catalog := svc.parseTack2AICatalog("image-channel", payload.Data)
	adapter, ok := svc.protocolRegistry().Resolve("tack2ai-image")
	if !ok {
		t.Fatal("plugin adapter did not load")
	}
	for _, tt := range []struct {
		id, size, ratio string
	}{
		{"models/Brand New Image", "1024x1024", ""},
		{"future-tier-image", "2K", "16:9"},
	} {
		draft := catalog.drafts[tt.id]
		cfg, err := DecodeModelCapabilityConfig(draft.config)
		if err != nil || cfg == nil {
			t.Fatalf("%s profile = %v, %v / %s", tt.id, cfg, err, draft.info.UnavailableReason)
		}
		input := canvasGenerationInput{Mode: "image", Prompt: "海边", Config: providerConfig{Model: tt.id, InterfaceType: "tack2ai-image"}}
		if err := applyImageParameterValues(&input.Config, cfg.Image); err != nil {
			t.Fatal(err)
		}
		spec, err := adapter.BuildCreate(context.Background(), protocol.RequestContext{Request: protocolRequestFromInput(input)})
		if err != nil {
			t.Fatal(err)
		}
		body, ok := spec.Body.(map[string]any)
		if !ok {
			t.Fatalf("unexpected wire body type %T", spec.Body)
		}
		ratio, _ := body["aspect_ratio"].(string)
		if body["model"] != tt.id || body["size"] != tt.size || ratio != tt.ratio {
			t.Fatalf("%s wire shape = %v", tt.id, body)
		}
	}
}

func TestTack2AICatalogIndependentImageSizeAndRatio(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	adapter, ok := svc.protocolRegistry().Resolve("tack2ai-image")
	if !ok {
		t.Fatal("plugin adapter did not load")
	}
	banana := map[string]tack2aiParameter{
		"size":         {Values: []any{"1k", "2k", "4k"}, Default: "1k"},
		"aspect_ratio": {Type: json.RawMessage(`"string"`)},
	}
	midjourneyRatios := []any{"16:9", "1:1", "3:4", "4:3", "9:16"}
	for _, tc := range []struct {
		id         string
		references int
		parameters map[string]tack2aiParameter
		initial    string
	}{
		{"muse-image", 10, map[string]tack2aiParameter{"aspect_ratio": {Values: []any{"16:9", "1:1", "2:3", "3:2", "3:4", "4:3", "9:16"}, Default: "1:1"}}, "1:1"},
		{"banana-2.1 async", 5, banana, "1k"},
		{"banana-2 async", 5, banana, "1k"},
		{"midjourney-v9", 20, map[string]tack2aiParameter{"aspect_ratio": {Values: midjourneyRatios, Default: "1:1"}}, "1:1"},
		{"midjourney-niji-8", 14, map[string]tack2aiParameter{"aspect_ratio": {Values: midjourneyRatios}}, "16:9"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			contract := &tack2aiContract{Modalities: []string{"image"}, Parameters: tc.parameters}
			contract.Inputs.Images.Max = tc.references
			item := tack2aiCatalogModel{ID: tc.id, Endpoints: []string{"image-generation"}, Contract: contract}
			draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[tc.id]
			cfg, err := DecodeModelCapabilityConfig(draft.config)
			if err != nil || cfg == nil || cfg.Image == nil {
				t.Fatalf("invalid image profile: %v %s", err, draft.info.UnavailableReason)
			}
			option, field, other := "aspectRatio", "aspect_ratio", "size"
			if len(tc.parameters["size"].Values) > 0 {
				option, field, other = "imageResolution", "size", "aspect_ratio"
			}
			base := providerConfig{Model: tc.id, InterfaceType: draft.info.Protocol, CapabilityConfig: cfg}
			images := make([]providerMedia, tc.references)
			for i := range images {
				images[i].URL = "https://example.com/source.png"
			}
			for _, choice := range append([]any{nil}, tc.parameters[field].Values...) {
				want := choice
				if choice == nil {
					want = tc.initial
				}
				for _, refs := range []int{0, 1, tc.references} {
					input := canvasGenerationInput{Mode: "image", Prompt: "海边", Config: base, ReferenceImages: images[:refs]}
					if choice != nil {
						input.Config.ImageParameters = map[string]any{option: choice}
					}
					if err := validateImageTaskWithResolvedSize(nil, &input, cfg.Image); err != nil {
						t.Fatal(err)
					}
					spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
					body := protocolBodyObject(spec.Body)
					sources, _ := body["image"].([]any)
					if _, extra := body[other]; extra || body[field] != want || spec.ContentType != "application/json" || len(sources) != refs || len(spec.Files) != 0 {
						t.Fatalf("%s=%v, refs=%d: body=%v contentType=%s", option, choice, refs, body, spec.ContentType)
					}
					for i, src := range sources {
						if src != images[i].URL {
							t.Fatalf("reference %d = %v", i, src)
						}
					}
				}
			}
			invalid := map[string]any{"imageResolution": "1k", "aspectRatio": "1:1", "size": "1024x1024", "count": 2}
			invalid[option] = "invalid"
			for name, value := range invalid {
				config := base
				config.ImageParameters = map[string]any{name: value}
				if err := applyImageParameterValues(&config, cfg.Image); err == nil {
					t.Errorf("accepted unsupported %s=%v", name, value)
				}
			}
		})
	}
}

func TestTack2AICatalogRejectsCollidingIDs(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	var payload struct{ Data []tack2aiCatalogModel }
	if err := json.Unmarshal([]byte(tack2aiNewModels), &payload); err != nil {
		t.Fatal(err)
	}
	duplicate := payload.Data[0]
	duplicate.ID = "brand new image"
	catalog := svc.parseTack2AICatalog("channel", append(payload.Data, duplicate))
	for _, id := range []string{payload.Data[0].ID, duplicate.ID} {
		info := catalog.drafts[id].info
		if info.Fingerprint != "" || info.UnavailableReason == "" {
			t.Fatalf("ambiguous ID %q is importable: %#v", id, info)
		}
	}
}

func TestTack2AICatalogOpenPixelsPassHostValidation(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	var item tack2aiCatalogModel
	raw := `{"id":"open-pixels","supported_endpoint_types":["image-generation"],"x_td":{"modalities":["image"],"parameters":{"size":{"semantic_id":"image.size.dimensions"}}}}`
	if err := json.Unmarshal([]byte(raw), &item); err != nil {
		t.Fatal(err)
	}
	draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	cfg, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || cfg == nil || !cfg.Image.Size.AllowCustom {
		t.Fatalf("profile = %#v %v %s", cfg, err, draft.info.UnavailableReason)
	}
	if err := imageSizePresetReadyError(cfg.Image, draft.info.Protocol); err != nil {
		t.Fatal(err)
	}
	for _, size := range []string{"1024x1024", "1:1", "bad"} {
		input := providerConfig{InterfaceType: draft.info.Protocol, Size: size}
		if err := applyImageParameterValues(&input, cfg.Image); (err == nil) != (size == "1024x1024") {
			t.Fatalf("size %s: %v", size, err)
		}
	}
}

func TestTack2AIStableAudioDurationAdmission(t *testing.T) {
	const stable = "seedance-2.5 stable"
	for _, tc := range []struct {
		name      string
		model     string
		durations []int64
		wantError bool
	}{
		{"at limit", stable, []int64{15_000, 15_200}, false},
		{"over by one millisecond", stable, []int64{15_000, 15_201}, true},
		{"six references", stable, []int64{4362, 2691, 3448, 7523, 4362, 9639}, true},
		{"unknown duration", stable, []int64{0, 30_200}, false},
		{"other model", "future-movie", []int64{32_025}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			profile := &VideoCapabilityConfig{
				providerModel: tc.model,
				Tack2AI:       &Tack2AIVideoCapability{Modes: []string{"multi_ref"}},
				References:    VideoReferenceConfig{MaxAudios: 10},
				Operations:    []string{"reference_to_video"},
				Duration:      VideoDurationConfig{Min: 4, Max: 15, Step: 1},
			}
			input := canvasGenerationInput{
				Mode:     "video",
				Config:   providerConfig{InterfaceType: "tack2ai-video", Model: "channel-alias", VideoSeconds: "6"},
				Metadata: map[string]any{"videoEditOperation": "reference_to_video"},
			}
			for _, ms := range tc.durations {
				input.ReferenceAudios = append(input.ReferenceAudios, providerMedia{DurationMs: ms})
			}
			err := validateVideoTask(profile, input)
			if !tc.wantError {
				if err != nil {
					t.Fatal(err)
				}
				return
			}
			var issue *modelCapabilityArgumentError
			if !errors.As(err, &issue) || issue.Field != "referenceNodeIds" || issue.Issue != "unsupported_value" || !strings.Contains(err.Error(), "30.2 秒") {
				t.Fatalf("unexpected reference duration error: %v", err)
			}
		})
	}
}

func TestTack2AICatalogChecksVideoModesBeforeCreate(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	var item tack2aiCatalogModel
	raw := `{"id":"condition-video","supported_endpoint_types":["openai-video"],"x_td":{"modalities":["video"],"inputs":{"images":{"max":3},"videos":{"max":3}},"parameters":{"duration":{"min":4,"max":15},"ratio":{"values":["16:9","adaptive"]},"mode":{"values":["text_to_video","image_to_video","first_last_frame","multi_ref"],"media_constraints":{"image_to_video":{"required_types":["first_frame"],"allowed_types":["first_frame"]},"multi_ref":{"forbidden_types":["first_frame","last_frame"]}}}},"parameter_conditions":[{"when":{"parameter":"mode","equals":"multi_ref"},"parameters":{"duration":{"max":10}}},{"when":{"parameter":"mode","in":["image_to_video","first_last_frame"]},"parameters":{"ratio":{"values":["adaptive"]}}}]}}`
	if err := json.Unmarshal([]byte(raw), &item); err != nil {
		t.Fatal(err)
	}
	draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	cfg, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || cfg == nil {
		t.Fatalf("profile = %#v %v %s", cfg, err, draft.info.UnavailableReason)
	}
	input := canvasGenerationInput{Mode: "video", Prompt: "山", Config: providerConfig{Model: item.ID, InterfaceType: "tack2ai-video", VideoSeconds: "11", Size: "16:9"},
		Metadata: map[string]any{"videoEditOperation": "reference_to_video"}, ReferenceVideos: []providerMedia{{URL: "https://example.com/reference.mp4"}}, VideoCapability: cfg.Video}
	if err := validateVideoTask(cfg.Video, input); err == nil {
		t.Fatal("conditional multi-reference duration was not enforced")
	}
	input.Config.VideoSeconds = "10"
	if err := validateVideoTask(cfg.Video, input); err != nil {
		t.Fatal(err)
	}
	input.Metadata["videoEditOperation"] = "image_to_video"
	input.ReferenceVideos = nil
	input.ReferenceImages = []providerMedia{{URL: "https://example.com/reference.png", Role: "first_frame"}}
	if err := validateVideoTask(cfg.Video, input); err == nil {
		t.Fatal("conditional image-to-video ratio was not enforced")
	}
	input.Config.Size = "adaptive"
	if err := validateVideoTask(cfg.Video, input); err != nil {
		t.Fatal(err)
	}
	adapter, ok := svc.protocolRegistry().Resolve("tack2ai-video")
	if !ok {
		t.Fatal("plugin adapter did not load")
	}
	spec, err := adapter.BuildCreate(context.Background(), protocol.RequestContext{Request: protocolRequestFromInput(input)})
	if err != nil {
		t.Fatal(err)
	}
	body := spec.Body.(map[string]any)
	if body["mode"] != "image_to_video" || body["aspect_ratio"] != "adaptive" || body["size"] != nil || body["input_reference"] == nil {
		t.Fatalf("mismatched gateway mode or ratio: %v", body)
	}
	input.VideoCapability.Tack2AI.Media["image_to_video"] = Tack2AIVideoMediaLimit{Allowed: []string{"reference_image"}, Required: []string{"reference_image"}}
	if err := validateVideoTask(cfg.Video, input); err != nil {
		t.Fatal(err)
	}
	spec, err = adapter.BuildCreate(context.Background(), protocol.RequestContext{Request: protocolRequestFromInput(input)})
	if err != nil {
		t.Fatal(err)
	}
	body = spec.Body.(map[string]any)
	if body["input_reference"] != nil || body["references"] == nil {
		t.Fatalf("single-image reference role did not reach wire: %v", body)
	}
	input.Metadata["videoEditOperation"] = "reference_to_video"
	input.ReferenceVideos = []providerMedia{{URL: "https://example.com/reference.mp4"}}
	if err := validateVideoTask(cfg.Video, input); err == nil {
		t.Fatal("forbidden first frame was accepted in multi-reference mode")
	}
}

func TestTack2AICatalogVideoReferenceConditions(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	adapter, ok := svc.protocolRegistry().Resolve("tack2ai-video")
	if !ok {
		t.Fatal("plugin adapter did not load")
	}
	const raw = `{"id":"conditional","supported_endpoint_types":["openai-video"],"x_td":{
		"contract_id":"td.video.v1","modalities":["video"],"inputs":{"videos":{"max":3}},
		"parameters":{"duration":{"min":4,"max":15,"default":5},"resolution":{"values":["720p"]},
			"ratio":{"values":["adaptive","16:9"]},"mode":{"values":["text_to_video","multi_ref"]},
			"parameters":{"properties":{"omni_reference_task_type":{"type":"string","values":["auto","edit","extend","reference"]}}}},
		"parameter_conditions":[
			{"when":{"parameter":"duration","equals":4},"reference_media":{"max_items_by_type":{"video":0}}},
			{"when":{"parameter":"mode","equals":"multi_ref"},"parameters":{"omni_reference_task_type":{"values":["auto","edit","reference"]}}},
			{"when":{"parameter":"mode","in":["text_to_video"]},"parameters":{"omni_reference_task_type":{"values":["auto"]}}},
			{"when":{"parameter":"omni_reference_task_type","equals":"edit"},"parameters":{"ratio":{"values":["adaptive"]}}}
		]}}`
	parse := func(data string) tack2aiCatalogDraft {
		t.Helper()
		var item tack2aiCatalogModel
		if err := json.Unmarshal([]byte(data), &item); err != nil {
			t.Fatal(err)
		}
		return svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	}
	draft := parse(raw)
	cfg, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || cfg == nil || cfg.Video == nil {
		t.Fatalf("profile = %v: %s", err, draft.info.UnavailableReason)
	}
	for _, tc := range []struct {
		name, seconds, ratio string
		taskType             any
		video, allowed       bool
	}{
		{"text-four", "4", "16:9", nil, false, true},
		{"reference-four", "4", "16:9", nil, true, false},
		{"reference-five", "5", "16:9", nil, true, true},
		{"reference-explicit", "5", "16:9", "reference", true, true},
		{"edit", "5", "adaptive", "edit", true, true},
		{"edit-wrong-ratio", "5", "16:9", "edit", true, false},
		{"text-edit", "5", "adaptive", "edit", false, false},
		{"unsupported-extend", "5", "adaptive", "extend", true, false},
		{"invalid-task-type", "5", "adaptive", true, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			options := map[string]any{}
			if tc.taskType != nil {
				options["omni_reference_task_type"] = tc.taskType
			}
			input := canvasGenerationInput{
				Mode: "video", Prompt: "海边", VideoCapability: cfg.Video,
				Config:   providerConfig{ChannelID: "channel", Model: draft.info.ID, InterfaceType: draft.info.Protocol, Size: tc.ratio, VQuality: "720p", VideoSeconds: tc.seconds},
				Metadata: map[string]any{"providerOptions": map[string]any{"tack2ai-video": map[string]any{"metadata": options}}},
			}
			if tc.video {
				input.Metadata["videoEditOperation"] = "reference_to_video"
				input.ReferenceVideos = []providerMedia{{URL: "https://example.com/reference.mp4"}}
			}
			err := validateVideoTask(cfg.Video, input)
			if (err == nil) != tc.allowed {
				t.Fatalf("allowed = %v, got %v", tc.allowed, err)
			}
			if tc.allowed {
				spec := tack2aiAuditCreate(t, adapter, protocolRequestFromInput(input))
				if got := protocolBodyObject(protocolBodyObject(spec.Body)["parameters"])["omni_reference_task_type"]; got != tc.taskType {
					t.Fatalf("task type = %v, want %v", got, tc.taskType)
				}
			}
		})
	}
	for _, invalid := range []string{
		strings.Replace(raw, `"equals":4`, `"equals":4.5`, 1),
		strings.Replace(raw, `"video":0`, `"video":-1`, 1),
		strings.Replace(raw, `"video":0`, `"video":0,"unhandled":1`, 1),
		strings.Replace(raw, `"max_items_by_type"`, `"unknown_limit"`, 1),
		strings.Replace(raw, `"omni_reference_task_type":{"values"`, `"unknown_option":{"values"`, 1),
	} {
		if rejected := parse(invalid); rejected.info.UnavailableReason == "" || rejected.config != "" {
			t.Fatalf("unrepresentable condition imported: %s", invalid)
		}
	}
}

func TestTack2AISystemVideoDraftContract(t *testing.T) {
	request := protocol.GenerationRequest{
		Model: "doubao-seedance-2-5-260628", Prompt: "海边", Duration: 5, Resolution: "480p",
		VideoDraft: &protocol.VideoDraftRequest{Create: true},
	}
	spec := protocol.RequestSpec{
		Path: "/v1/videos", Headers: map[string]string{"X-TD-Contract": "td.video.v1"},
		Body: map[string]any{"model": request.Model, "prompt": request.Prompt, "parameters": map[string]any{"draft": true}},
	}
	if err := applyTack2AIVideoV1Contract(&spec, request, false, false); err != nil {
		t.Fatal(err)
	}
	if got := protocolBodyObject(protocolBodyObject(spec.Body)["parameters"])["draft"]; got != true {
		t.Fatalf("draft = %v", got)
	}
	request.VideoDraft = nil
	if err := applyTack2AIVideoV1Contract(&spec, request, false, false); err != nil {
		t.Fatal(err)
	}
	if _, present := protocolBodyObject(protocolBodyObject(spec.Body)["parameters"])["draft"]; present {
		t.Fatal("plugin parameters alone enabled draft creation")
	}
	request.VideoDraft = &protocol.VideoDraftRequest{TaskID: "draft-id"}
	request.Resolution = "1080p"
	spec.Body = map[string]any{"model": request.Model, "draft_task_id": "draft-id", "resolution": request.Resolution}
	if err := applyTack2AIVideoV1Contract(&spec, request, false, false); err != nil {
		t.Fatal(err)
	}
	if body := protocolBodyObject(spec.Body); len(body) != 3 || body["draft_task_id"] != "draft-id" || body["resolution"] != "1080p" {
		t.Fatalf("unexpected draft upgrade: %#v", body)
	}
	request.VideoDraft.TaskID = "other-id"
	if err := applyTack2AIVideoV1Contract(&spec, request, false, false); err == nil {
		t.Fatal("mismatched draft task ID was accepted")
	}
}

func TestTack2AICatalogUsesDeclaredSpeechReferenceLimits(t *testing.T) {
	svc := &Service{pluginRuntime: tack2aiTestRuntime(t)}
	var item tack2aiCatalogModel
	raw := `{"id":"reference-speech","supported_endpoint_types":["audio-speech"],"x_td":{"modalities":["audio"],"operations":["speech"],"inputs":{"audios":{"max":3},"images":{"max":1}},"result":{"resource":"audio"},"parameters":{"input":{"required":true,"max_length":2048},"metadata":{"properties":{"references":{"audio_image_mutually_exclusive":true,"items":{"properties":{"audio_url":{},"audio_data":{},"image_url":{},"image_data":{}}}}}}}}}`
	if err := json.Unmarshal([]byte(raw), &item); err != nil {
		t.Fatal(err)
	}
	draft := svc.parseTack2AICatalog("channel", []tack2aiCatalogModel{item}).drafts[item.ID]
	cfg, err := DecodeModelCapabilityConfig(draft.config)
	if err != nil || cfg == nil || cfg.Audio == nil {
		t.Fatalf("profile = %#v %v %s", cfg, err, draft.info.UnavailableReason)
	}
	if cfg.Audio.ReferenceEncoding != "metadata.references" || cfg.Audio.MaxAudios != 3 || cfg.Audio.MaxImages != 1 || cfg.Audio.MaxReferences != 3 || cfg.Audio.VoiceDefault != "" {
		t.Fatalf("bad speech profile: %#v", cfg.Audio)
	}
}

func TestTack2AICatalogSpeechProfileSurvivesPriceEdit(t *testing.T) {
	svc, db := newChannelModelTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	admin := &model.User{ID: "catalog-admin", Role: model.UserRoleAdmin}
	channel := model.ModelChannel{ID: "speech-channel", UserID: admin.ID, Scope: model.ChannelScopeSystem, BaseURL: "https://ai.tack2ai.cn", APIFormat: "openai"}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	modelRow := model.ChannelModel{ID: "speech-item", ChannelID: channel.ID, ModelKey: "Speech",
		ProviderModelKey: "models/Speech", Capability: "audio", Protocol: "tack2ai-audio",
		CapabilityConfigJSON: `{"version":1,"audio":{"voiceDefault":"voice-x","formatDefault":"wav"}}`}
	if err := db.Create(&modelRow).Error; err != nil {
		t.Fatal(err)
	}
	got, err := svc.SaveAdminChannelModel(admin, channel.ID, modelRow.ID, ChannelModelRequest{
		ExpectedUpdatedAt: modelRow.UpdatedAt, ExpectedPriceVersion: modelRow.PriceVersion,
		ModelKey: modelRow.ModelKey, ProviderModelKey: modelRow.ProviderModelKey,
		Capability: "audio", Protocol: "tack2ai-audio", BillingMode: "fixed_request",
		PriceConfigured: true, UnitPriceMicrocredits: 500,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.CapabilityConfigJSON != modelRow.CapabilityConfigJSON || got.ProviderModelKey != modelRow.ProviderModelKey || len(got.PriceTiers) != 1 ||
		got.PriceTiers[0].ProviderModelKey != modelRow.ProviderModelKey || got.Enabled {
		t.Fatalf("price edit modified capabilities, ID or activation: %#v", got)
	}
}

func TestTack2AIAudioTaskChannelContract(t *testing.T) {
	svc, db, admin := seedBatchUpdates(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	installTack2AIAudioTasks(t, svc.pluginRuntime)
	channel, err := svc.repo.AdminSystemChannel("channel")
	if err != nil {
		t.Fatal(err)
	}
	var item tack2aiCatalogModel
	const raw = `{"id":"models/Audio Task","supported_endpoint_types":["audio-tasks"],"x_td":{"contract_id":"td.audio.v1","modalities":["audio"],"operations":["audio_generation"],"parameters":{"prompt":{"max_length":3000},"format":{"values":["mp3","pcm","wav"]}},"result":{"resource":"audio","content_endpoint":"/v1/tasks/{task_id}/artifacts/{key}/content"}}}`
	if err := json.Unmarshal([]byte(raw), &item); err != nil {
		t.Fatal(err)
	}
	catalog := svc.parseTack2AICatalog(channel.ID, []tack2aiCatalogModel{item})
	draft := catalog.drafts[item.ID]
	result, err := svc.importAdminChannelModelSelection(channel, catalog, []string{item.ID}, map[string]string{item.ID: draft.info.Fingerprint})
	if err != nil || result.Added != 1 {
		t.Fatalf("import: %v (%s)", err, draft.info.UnavailableReason)
	}
	saved, err := svc.repo.ChannelModelByKeyIncludingDisabled(channel.ID, "Audio Task")
	if err != nil || saved.Protocol != tack2aiAudioTaskProtocol || saved.Enabled || saved.PriceConfigured || saved.ProviderModelKey != item.ID || strings.Contains(saved.CapabilityConfigJSON, "pcm") {
		t.Fatalf("incorrect initial audio model: %+v, %v", saved, err)
	}
	edited, err := svc.SaveAdminChannelModel(admin, channel.ID, saved.ID, ChannelModelRequest{
		ExpectedUpdatedAt: saved.UpdatedAt, ExpectedPriceVersion: saved.PriceVersion,
		ModelKey: saved.ModelKey, ProviderModelKey: saved.ProviderModelKey, Protocol: string(saved.Protocol), Capability: "audio",
		BillingMode: "fixed_request", PriceConfigured: true, UnitPriceMicrocredits: 25,
	})
	if err != nil || edited.CapabilityConfigJSON != draft.config || edited.ProviderModelKey != item.ID || len(edited.PriceTiers) != 1 || edited.PriceTiers[0].ProviderModelKey != item.ID {
		t.Fatalf("price edit erased the audio contract: %+v, %v", edited, err)
	}
	exported, err := exportChannelModel(*edited, true)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := normalizeTack2AIImportedModel(SystemChannelExportChannel{CatalogProviderID: "tack2ai"}, exported)
	if err != nil || restored.Protocol != tack2aiAudioTaskProtocol || restored.ProtocolRelease != "" || restored.CapabilityConfig == nil || restored.CapabilityConfig.Audio == nil || restored.CapabilityConfig.Audio.MaxInputChars != 3000 {
		t.Fatalf("lost asynchronous protocol during channel transfer: %+v, %v", restored, err)
	}

	// 普通语音缺少异步任务的目录能力，任一条不兼容都应保持整批不变。
	speech := model.ChannelModel{ID: "speech", ChannelID: channel.ID, ModelKey: "speech", Capability: "audio", Protocol: tack2aiAudioProtocol}
	if err := db.Create(&speech).Error; err != nil {
		t.Fatal(err)
	}
	for _, api := range []string{"batch", "protocol"} {
		t.Run(api, func(t *testing.T) {
			var n int
			var err error
			if api == "protocol" {
				n, err = svc.UpdateAdminChannelModelsProtocol(admin, channel.ID, []string{saved.ID, speech.ID}, tack2aiAudioTaskProtocol)
			} else {
				changes := BatchChannelModelChanges{Protocol: batchText(tack2aiAudioTaskProtocol)}
				n, err = svc.BatchUpdateAdminChannelModels(admin, channel.ID, []BatchChannelModelUpdate{batchRequest(t, svc, saved.ID, changes), batchRequest(t, svc, speech.ID, changes)})
			}
			if err == nil || n != 0 || !strings.Contains(err.Error(), "异步音频模型能力") {
				t.Fatalf("invalid protocol switch: updated=%d err=%v", n, err)
			}
			for _, before := range []*model.ChannelModel{edited, &speech} {
				current, err := svc.repo.ChannelModelByID(channel.ID, before.ID)
				if err != nil || current.Protocol != before.Protocol || current.CapabilityConfigJSON != before.CapabilityConfigJSON || !current.UpdatedAt.Equal(before.UpdatedAt) {
					t.Fatalf("partial update to %s: %v", before.ID, err)
				}
			}
		})
	}
}

func TestTack2AICatalogImportsValidatedModelsWithoutOverwriting(t *testing.T) {
	svc, db := newChannelModelTestService(t)
	svc.pluginRuntime = tack2aiTestRuntime(t)
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	body, status := tack2aiNewModels, http.StatusOK
	toolStatus := http.StatusOK
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer test-only-key" {
			t.Errorf("unexpected metadata request: %s %s", r.Method, r.URL.Path)
		}
		switch r.URL.Path {
		case "/v1/catalog/models":
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		case "/v1/tools/models":
			w.WriteHeader(toolStatus)
			_, _ = w.Write([]byte(`{"success":true,"data":[{"tool":"kandinsky-image-upscale","prices":[{"version":"2x"},{"version":"4x"}]}]}`))
		default:
			t.Errorf("unexpected metadata path: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	channel := model.ModelChannel{ID: "catalog-channel", Scope: model.ChannelScopeSystem, BaseURL: "https://ai.tack2ai.cn", APIKey: "test-only-key"}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	fetch := func() (*adminModelCatalog, error) {
		return svc.fetchTack2AICatalog(context.Background(), &channel, upstream.URL+"/v1/catalog/models")
	}
	catalog, err := fetch()
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.models) != 8 {
		t.Fatalf("expected all 8 entries in preview, got %v", catalog.models)
	}
	for id, protocol := range map[string]string{
		"models/Brand New Image": "tack2ai-image", "future-tier-image": "tack2ai-image", "future-movie": "tack2ai-video",
		"future-speech": "tack2ai-audio", "future-chat": "tack2ai-chat",
		tack2aiKandinskyModel: tack2aiImageUpscaleProtocol,
	} {
		draft := catalog.drafts[id]
		if draft.info.Protocol != protocol || draft.info.Fingerprint == "" || draft.info.UnavailableReason != "" {
			t.Errorf("draft %q = %#v", id, draft.info)
		}
	}
	for _, id := range []string{"not-speech", "needs-dynamic-parameters"} {
		if catalog.drafts[id].info.UnavailableReason == "" {
			t.Errorf("%s was not blocked", id)
		}
	}
	text, err := DecodeModelCapabilityConfig(catalog.drafts["future-chat"].config)
	if err != nil || text == nil || text.Text.MaxOutputTokens != 8192 {
		t.Fatalf("chat budget lost: %#v, %v", text, err)
	}
	var count int64
	if err := db.Model(&model.ChannelModel{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("read-only catalog preview wrote to database: %d, %v", count, err)
	}

	ids := []string{"models/Brand New Image", "future-movie", "future-speech"}
	fingerprints := map[string]string{}
	for _, id := range ids {
		fingerprints[id] = catalog.drafts[id].info.Fingerprint
	}
	if _, err := svc.importAdminChannelModelSelection(&channel, catalog, ids, nil); err == nil {
		t.Fatal("official catalog selection accepted without fingerprints")
	}
	body = strings.Replace(tack2aiNewModels, "image-r1", "image-r2", 1)
	changed, err := fetch()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.importAdminChannelModelSelection(&channel, changed, ids, fingerprints); err == nil {
		t.Fatal("stale preview was accepted")
	}
	result, err := svc.importAdminChannelModelSelection(&channel, catalog, ids, fingerprints)
	if err != nil || result.Added != 3 {
		t.Fatalf("import = %#v, %v", result, err)
	}
	var first model.ChannelModel
	if err := db.First(&first, "provider_model_key = ?", ids[0]).Error; err != nil {
		t.Fatal(err)
	}
	if first.Enabled || first.PriceConfigured || first.UnitPriceMicrocredits != 0 || first.Protocol != "tack2ai-image" ||
		first.ModelKey != "Brand New Image" || first.ProviderModelKey != ids[0] || first.CapabilityConfigJSON == "" {
		t.Fatalf("bad imported defaults: %#v", first)
	}
	if err := db.Model(&first).Updates(map[string]any{"enabled": true, "price_configured": true, "unit_price_microcredits": 73}).Error; err != nil {
		t.Fatal(err)
	}
	result, err = svc.importAdminChannelModelSelection(&channel, changed, ids[:1], fingerprints)
	if err != nil || result.Added != 0 {
		t.Fatalf("existing row should be skipped, result = %#v, %v", result, err)
	}
	var still model.ChannelModel
	if err := db.First(&still, "id = ?", first.ID).Error; err != nil || !still.Enabled || !still.PriceConfigured || still.UnitPriceMicrocredits != 73 || still.CapabilityConfigJSON != first.CapabilityConfigJSON {
		t.Fatalf("existing row was changed: %#v, %v", still, err)
	}
	toolStatus = http.StatusForbidden
	restricted, err := fetch()
	if err != nil {
		t.Fatal(err)
	}
	tool := restricted.drafts[tack2aiKandinskyModel]
	if tool.info.UnavailableReason != "源点动力媒体工具目录请求失败（HTTP 403）" || tool.config != "" || tool.info.Fingerprint != "" || restricted.drafts["future-movie"].info.Fingerprint == "" {
		t.Fatalf("unexpected restricted tool preview: %#v", tool.info)
	}
	status = http.StatusUnauthorized
	_, err = fetch()
	var failure *AuthError
	if err == nil || !errors.As(err, &failure) {
		t.Fatalf("failed authentication was not propagated: %v", err)
	}
}
