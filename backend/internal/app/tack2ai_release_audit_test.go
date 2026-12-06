package app

import (
	"encoding/json"
	"os"
	"strconv"
	"testing"

	"yingce/backend/internal/protocol"
)

func TestTack2AIReleaseAudit(t *testing.T) {
	packagePath, catalogPath := os.Getenv("YINGCE_TD_RELEASE_AUDIT_PACKAGE"), os.Getenv("YINGCE_TD_RELEASE_AUDIT_CATALOG")
	if packagePath == "" || catalogPath == "" {
		t.Skip("set release package and catalog snapshot paths")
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
	if _, err := runtime.install(raw, "tack2ai.yingce-plugin"); err != nil {
		t.Fatal(err)
	}
	raw, err = os.ReadFile(catalogPath)
	if err != nil {
		t.Fatal(err)
	}
	var snapshot struct{ Data []tack2aiCatalogModel }
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		t.Fatal(err)
	}
	service := &Service{pluginRuntime: runtime}
	catalog := service.parseTack2AICatalog("release-audit", snapshot.Data)
	for _, item := range snapshot.Data {
		t.Run(item.ID, func(t *testing.T) {
			model := catalog.drafts[item.ID]
			if model.info.UnavailableReason != "" {
				t.Fatal(model.info.UnavailableReason)
			}
			config, err := DecodeModelCapabilityConfig(model.config)
			if err != nil {
				t.Fatal(err)
			}
			adapter, ok := service.protocolRegistry().Resolve(model.info.Protocol)
			if !ok {
				t.Fatal("plugin adapter not found")
			}
			input := canvasGenerationInput{Mode: model.info.Capability, Prompt: "A red object", Config: providerConfig{Model: item.ID, InterfaceType: model.info.Protocol}}
			if config.Image != nil {
				if err := applyImageParameterValues(&input.Config, config.Image); err != nil {
					t.Fatal(err)
				}
				request := protocolRequestFromInput(input)
				spec, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
				if err != nil {
					t.Fatal(err)
				}
				body := spec.Body.(map[string]any)
				for _, field := range []string{"size", "aspect_ratio"} {
					if want, ok := item.Contract.Parameters[field].Default.(string); ok && want != "" && body[field] != want {
						t.Errorf("%s = %v, want %s", field, body[field], want)
					}
				}
				if config.Image.References.MaxImages > 0 {
					request.Images = []protocol.MediaReference{{URL: "https://example.com/image.png"}}
					edit, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
					if err != nil {
						t.Fatal(err)
					}
					if edit.Path != "/v1/images/edits" || edit.Body.(map[string]any)["image"] == nil {
						t.Fatalf("unexpected image edit request: %#v", edit)
					}
				}
				return
			}
			video := config.Video
			input.VideoCapability = video
			input.Config.Size, input.Config.VQuality = video.DefaultRatio, video.DefaultResolution
			input.Config.VideoSeconds = strconv.Itoa(video.Duration.Default)
			input.Config.VideoGenerateAudio = strconv.FormatBool(video.GenerateAudio.Supported)
			input.Config.VideoWatermark = strconv.FormatBool(video.Watermark.Supported)
			spec, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: protocolRequestFromInput(input)})
			if err != nil {
				t.Fatal(err)
			}
			fields := video.Tack2AI.OutputParameters
			body := spec.Body.(map[string]any)
			parameters, _ := body["parameters"].(map[string]any)
			for _, field := range []string{fields.Audio, fields.Watermark} {
				if field != "" && parameters[field] != true {
					t.Errorf("enabled %s = %v", field, parameters[field])
				}
			}
			aliases := []string{"generate_audio", "audio", "watermark", "aigc_watermark"}
			legacy := make(map[string]any, len(aliases))
			for _, field := range aliases {
				legacy[field] = true
			}
			input.Config.VideoGenerateAudio, input.Config.VideoWatermark = "false", "false"
			input.Metadata = map[string]any{"providerOptions": map[string]any{"tack2ai-video": map[string]any{"metadata": legacy}}}
			spec, err = adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: protocolRequestFromInput(input)})
			if err != nil {
				t.Fatal(err)
			}
			parameters, _ = spec.Body.(map[string]any)["parameters"].(map[string]any)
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
			switch item.ID {
			case "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "minimax h3":
				input.Config.Size = "16:9"
				input.ReferenceImages = []providerMedia{{URL: "https://example.com/first.png", Role: "first_frame"}, {URL: "https://example.com/last.png", Role: "last_frame"}}
				request := protocolRequestFromInput(input)
				spec, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
				if err != nil {
					t.Fatal(err)
				}
				if item.ID == "minimax h3" {
					if err := applyTack2AIH3VideoContract(&spec, request, false); err != nil {
						t.Fatal(err)
					}
				}
				if got := spec.Body.(map[string]any)["ratio"]; got != "adaptive" {
					t.Fatalf("frame mode ratio = %v", got)
				}
			}
			if item.ID == "doubao-seedance-2-5-260628" {
				if video.Draft == nil || video.Draft.Resolution != "480p" {
					t.Fatalf("draft profile = %#v", video.Draft)
				}
				request := protocolRequestFromInput(input)
				request.VideoDraft = &protocol.VideoDraftRequest{Create: true}
				request.Resolution = "480p"
				spec, err := adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
				if err != nil {
					t.Fatal(err)
				}
				if got := spec.Body.(map[string]any)["parameters"].(map[string]any)["draft"]; got != true {
					t.Fatalf("draft = %v", got)
				}
				request.Inputs, request.Images, request.Prompt = nil, nil, ""
				request.Resolution, request.Duration = "1080p", 0
				request.GenerateAudio, request.Watermark = false, false
				request.VideoDraft = &protocol.VideoDraftRequest{TaskID: "draft-task"}
				spec, err = adapter.BuildCreate(t.Context(), protocol.RequestContext{Request: request})
				if err != nil {
					t.Fatal(err)
				}
				body := spec.Body.(map[string]any)
				if len(body) != 3 || body["draft_task_id"] != "draft-task" || body["resolution"] != "1080p" {
					t.Fatalf("finalize body = %#v", body)
				}
			}
		})
	}
}
