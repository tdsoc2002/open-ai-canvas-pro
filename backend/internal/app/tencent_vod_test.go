package app

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound/outboundtest"
	"yingce/backend/internal/protocol"
)

func TestTencentVODPrepareDirectRequest(t *testing.T) {
	const bucket = "test-bucket-1250000000.cos.ap-nanjing.myqcloud.com"
	const signedURL = "https://" + bucket + "/ref.png?q-signature=fixture"
	outboundtest.PublicDNS(t, bucket)
	cfg := providerConfig{ChannelID: "configured-channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123456789, Headers: []OutboundHeader{{Name: "X-TC-Action", Value: "invalid"}}}
	req := protocol.GenerationRequest{Model: "tencent-seedance-2-5-260628", Prompt: "测试", Operation: "image_to_video", Images: []protocol.MediaReference{{URL: signedURL, Role: "first_frame"}}, Resolution: "720p", Duration: 5}
	if err := prepareTencentVODRequest(&cfg, &req); err != nil {
		t.Fatal(err)
	}
	got, ok := req.Extra["tencentVod"].(tencentVODRequest)
	if !ok || got.SubAppID != 123456789 || got.ModelVersion != "2.5" || got.Output.Resolution != "720P" || got.Output.AspectRatio != "adaptive" || len(got.Files) != 1 || got.Files[0].Usage != "FirstFrame" || len(cfg.Headers) != 0 {
		t.Fatalf("unexpected payload: %#v", got)
	}
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", "tencent-vod-vs.yingce-plugin"))
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := protocol.ParsePluginPackage(data)
	if err != nil {
		t.Fatal(err)
	}
	adapters, err := protocol.LoadInstalledProviders(pkg.ManifestRaw, nil)
	if err != nil || len(adapters) != 1 {
		t.Fatalf("wrong provider: %v", err)
	}
	spec, err := adapters[0].BuildCreate(context.Background(), protocol.RequestContext{Request: req})
	if err != nil {
		t.Fatal(err)
	}
	wire, err := json.Marshal(spec.Body)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(wire), `"SubAppId":123456789`) || !strings.Contains(string(wire), `"FileInfos":[{"Category":"Image","Usage":"FirstFrame","Type":"Url","Url":"`+signedURL+`"}]`) {
		t.Fatalf("wrong wire request: %s", wire)
	}
	if strings.Contains(string(wire), "AudioGeneration") || strings.Contains(string(wire), "LogoAdd") {
		t.Fatalf("omitted options sent: %s", wire)
	}
	target, err := protocolRequestURL(cfg.BaseURL, spec)
	if err != nil || target != tencentVODBaseURL+"/" {
		t.Fatalf("create URL = %s, %v", target, err)
	}
	reqHTTP, err := http.NewRequest(spec.Method, target, strings.NewReader(string(wire)))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range spec.Headers {
		reqHTTP.Header.Set(name, value)
	}
	cfg.APIKey, cfg.SecretKey = "fake-id", "fake-key"
	if err := applyProtocolAuth(reqHTTP, cfg, spec.Auth); err != nil {
		t.Fatal(err)
	}
	if auth := reqHTTP.Header.Get("Authorization"); !strings.HasPrefix(auth, "TC3-HMAC-SHA256 Credential=fake-id/") || !strings.Contains(auth, "/vod/tc3_request") || reqHTTP.Header.Get("X-TC-Timestamp") == "" {
		t.Fatal("Tencent request was not signed")
	}
}

func TestTencentVODHappyWanModelNameByEndpoint(t *testing.T) {
	for _, tc := range []struct{ endpoint, wantName string }{
		{tencentVODBaseURL, "HappyWan"},
		{tencentVODInternationalBaseURL, "Happywan"},
	} {
		t.Run(tc.wantName, func(t *testing.T) {
			cfg := providerConfig{ChannelID: "configured-channel", BaseURL: tc.endpoint + "/", tencentVODAppID: 123456789}
			req := protocol.GenerationRequest{Model: "happywan-1.0", Prompt: "测试", Operation: "text_to_video", Resolution: "480P", AspectRatio: "16:9", Duration: 3}
			if err := prepareTencentVODRequest(&cfg, &req); err != nil {
				t.Fatal(err)
			}
			got := req.Extra["tencentVod"].(tencentVODRequest)
			if got.ModelName != tc.wantName || got.ModelVersion != "1.0" {
				t.Fatalf("model = %q / %q, want %q / 1.0", got.ModelName, got.ModelVersion, tc.wantName)
			}
		})
	}
}

func TestTencentVODHappyWanPrimeAutomaticDuration(t *testing.T) {
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceTencentVODVS), tencentVODHappyWanPrimeModel)
	spec, err := CapabilitySpecFromModelCapabilityConfig(profile, "video")
	if err != nil {
		t.Fatal(err)
	}
	intent := ModelRequestIntent{Capability: "video", Operation: "text_to_video", Options: map[string]any{"videoSeconds": -1, "vquality": "480P"}}
	if match := MatchCapability(spec, intent); !match.Matched {
		t.Fatalf("automatic duration rejected by routing: %#v", match)
	}
	cfg := providerConfig{ChannelID: "vod-channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123}
	req := protocol.GenerationRequest{Model: tencentVODHappyWanPrimeModel, Prompt: "test", Resolution: "480P", Duration: -1}
	if err := prepareTencentVODRequest(&cfg, &req); err != nil {
		t.Fatal(err)
	}
	wire := req.Extra["tencentVod"].(tencentVODRequest)
	if wire.ModelName != "HappyWan" || wire.ModelVersion != "1.0-prime" || wire.Output.Duration != -1 {
		t.Fatalf("unexpected HappyWan Prime request: %#v", wire)
	}
}

func TestTencentVODHappyWanSettlementReadsCompletedTaskParameters(t *testing.T) {
	svc, db := newMediaRecoveryTestService(t)
	binding, err := json.Marshal(taskProtocolBinding{
		Digest: "fixture-digest", ProviderID: string(model.ChannelInterfaceTencentVODVS),
		ChannelID: "channel", ChannelModelID: "channel-model", UpstreamModel: "happywan-1.0",
	})
	if err != nil {
		t.Fatal(err)
	}
	task := model.Task{
		ID: "auto-task", UserID: "happywan-user", BillingOrderID: "auto-order", Type: "canvas_video",
		Status: model.TaskStatusSucceeded, ProtocolBindingJSON: string(binding),
		InputJSON:  publicTaskInputJSON(`{"mode":"video","config":{"videoSeconds":"-1"}}`),
		ResultJSON: `{"video":{"resourceId":"auto-video","storageKey":"resource:auto-video"}}`,
	}
	const reserved = 13_500_000
	for _, row := range []any{
		&task,
		&model.Resource{ID: "auto-video", UserID: task.UserID, Kind: "video", DurationMs: 5042, Status: model.ResourceStatusReady},
		&model.CreditAccount{UserID: task.UserID, ReservedMicrocredits: reserved},
		&model.BillingOrder{ID: task.BillingOrderID, TaskID: task.ID, UserID: task.UserID, IdempotencyKey: "auto-request", Capability: "video",
			Model: "happywan-1.0", BillingMode: "per_second", Status: model.BillingStatusRunning, UnitPriceMicrocredits: 300_000,
			Quantity: 45, MultiplierBasisPoints: 10_000, AmountMicrocredits: reserved, ReservedAmountMicrocredits: reserved},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.terminalCoordinator().handleSuccess(&task); err != nil {
		t.Fatal(err)
	}
	order, err := svc.repo.BillingOrder(task.BillingOrderID)
	if err != nil || order == nil || order.ActualAmountMicrocredits != 1_800_000 || order.RefundedAmountMicrocredits != 11_700_000 {
		t.Fatalf("unexpected HappyWan automatic settlement: %#v, %v", order, err)
	}
	task.InputJSON = publicTaskInputJSON(`{"mode":"video","config":{"videoSeconds":"5"}}`)
	if _, handled, _ := svc.VideoProcessingOutputDurationMs(task); handled {
		t.Fatal("fixed output duration should continue to use its requested duration")
	}
}

func TestTencentVODKlingMiddleFramesPreserveCanvasOrder(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	input := canvasGenerationInput{
		Mode: "video", Prompt: "test", VideoCapability: &VideoCapabilityConfig{References: VideoReferenceConfig{MiddleFrames: true}},
		Config:   providerConfig{ChannelID: "vod-channel", InterfaceType: string(model.ChannelInterfaceTencentVODVS), Model: "kling-video-v4", BaseURL: tencentVODBaseURL, tencentVODAppID: 123, VideoSeconds: "3"},
		Metadata: map[string]any{"videoOperation": "first_last_frame", "videoStartFrameNodeId": "first", "videoEndFrameNodeId": "last", "videoMiddleFrameNodeIds": []any{"middle-a", "middle-b"}},
	}
	for _, name := range []string{"last", "middle-b", "middle-a", "first"} {
		input.ReferenceImages = append(input.ReferenceImages, providerMedia{ID: name, URL: "https://media.example.com/" + name})
	}
	req := protocolRequestFromInput(input)
	if err := prepareTencentVODRequest(&input.Config, &req); err != nil {
		t.Fatal(err)
	}
	files := req.Extra["tencentVod"].(tencentVODRequest).Files
	want := []string{"first", "middle-a", "middle-b", "last"}
	if len(files) != len(want) {
		t.Fatalf("unexpected files: %#v", files)
	}
	for index, name := range want {
		if files[index].URL != "https://media.example.com/"+name {
			t.Fatalf("unexpected frame order: %#v", files)
		}
	}
	if files[0].Usage != "FirstFrame" || files[1].ReferenceType != "middle_image" || files[2].ReferenceType != "middle_image" || files[3].Usage != "LastFrame" {
		t.Fatalf("unexpected frame roles: %#v", files)
	}
}

func TestTencentVODReferenceModesAndLimits(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	asset := func(role string, duration int64) protocol.MediaReference {
		return protocol.MediaReference{Role: role, URL: "https://media.example.com/fixture", Metadata: map[string]any{"durationMs": duration}}
	}
	for _, tc := range []struct {
		name           string
		model          string
		ratio          string
		operation      string
		resolution     string
		seconds        int
		images, videos []protocol.MediaReference
		options        map[string]map[string]any
		valid          bool
	}{
		{name: "canvas first-last frames", model: "2.5", operation: "image_to_video", images: []protocol.MediaReference{asset("first_frame", 0), asset("last_frame", 0)}, valid: true},
		{name: "frame ratio", model: "2.5", ratio: "16:9", operation: "image_to_video", images: []protocol.MediaReference{asset("first_frame", 0)}},
		{name: "last without first", model: "2.0", operation: "image_to_video", images: []protocol.MediaReference{asset("last_frame", 0)}},
		{name: "reference duration", model: "2.0", operation: "reference_to_video", videos: []protocol.MediaReference{asset("", 8000), asset("", 8000)}},
		{name: "reference allowed in 2.5", model: "2.5", operation: "reference_to_video", videos: []protocol.MediaReference{asset("", 8000), asset("", 8000)}, valid: true},
		{name: "2.5 allows editing", model: "2.5", operation: "inpaint", ratio: "16:9", seconds: 5, videos: []protocol.MediaReference{asset("", 4000)}, valid: true},
		{name: "2.5 rejects short edit source", model: "2.5", operation: "inpaint", videos: []protocol.MediaReference{asset("", 3999)}},
		{name: "2.5 rejects multiple edit sources", model: "2.5", operation: "inpaint", videos: []protocol.MediaReference{asset("", 4000), asset("", 4000)}},
		{name: "2.0 rejects editing", model: "2.0", operation: "inpaint", videos: []protocol.MediaReference{asset("", 4000)}},
		{name: "2.5 rejects extension operation", model: "2.5", operation: "extend", videos: []protocol.MediaReference{asset("", 2000)}},
		{name: "2.5 rejects extension task type", model: "2.5", operation: "reference_to_video", videos: []protocol.MediaReference{asset("", 2000)}, options: map[string]map[string]any{"tencent-vod-vs": {"omni_reference_task_type": "extend"}}},
		{name: "2.0 fast rejects 4K", model: "2.0-fast", resolution: "4K"},
		{name: "2.0 allows 4K", model: "2.0", resolution: "4K", valid: true},
		{name: "too long for mini", model: "2.0-mini", seconds: 16},
		{name: "mixed with first frame rejected", model: "2.0", images: []protocol.MediaReference{asset("first_frame", 0)}, videos: []protocol.MediaReference{asset("", 2000)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := providerConfig{ChannelID: "vod-channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123}
			req := protocol.GenerationRequest{Model: tc.model, Prompt: "test", Duration: tc.seconds, AspectRatio: tc.ratio, Resolution: tc.resolution, Operation: tc.operation, Images: tc.images, Videos: tc.videos, ProviderOptions: tc.options}
			if err := prepareTencentVODRequest(&cfg, &req); (err == nil) != tc.valid {
				t.Fatalf("valid=%v, got %v", tc.valid, err)
			}
			if tc.valid && tc.operation == "inpaint" {
				got := req.Extra["tencentVod"].(tencentVODRequest)
				if got.Output.Duration != -1 || got.Output.AspectRatio != "adaptive" || !strings.Contains(got.ExtInfo, `"omni_reference_task_type\":\"edit`) {
					t.Fatalf("wrong edit payload: %#v", got)
				}
			}
			if tc.valid && tc.model == "2.5" && tc.operation == "reference_to_video" {
				got := req.Extra["tencentVod"].(tencentVODRequest)
				if !strings.Contains(got.ExtInfo, `"omni_reference_task_type\":\"reference`) {
					t.Fatalf("wrong reference payload: %#v", got)
				}
			}
		})
	}
}

func TestTencentVODRejectsNonSystemChannelAndArbitraryHosts(t *testing.T) {
	req := protocol.GenerationRequest{Model: "2.0", Prompt: "test"}
	for _, c := range []providerConfig{
		{BaseURL: tencentVODBaseURL, tencentVODAppID: 123},
		{ChannelID: "system", BaseURL: "https://example.com", tencentVODAppID: 123},
		{ChannelID: "system", BaseURL: tencentVODBaseURL, Headers: []OutboundHeader{{Name: tencentVODAppIDHeader, Value: "-1"}}},
	} {
		if err := prepareTencentVODRequest(&c, &req); err == nil {
			t.Fatal("unsafe channel accepted")
		}
	}
}

func TestTencentVODAdminChannelSetting(t *testing.T) {
	appID := int64(123456789)
	sortOrder := 1
	if (ChannelRequest{SortOrder: &sortOrder, TencentVODAppID: &appID}).presentationOnly() {
		t.Fatal("combined app ID and sort update treated as sort-only")
	}
	channel, err := channelFromRequest(ChannelRequest{Name: "test channel", BaseURL: tencentVODBaseURL, TencentVODAppID: &appID}, model.ModelChannel{Scope: model.ChannelScopeSystem, BaseURL: tencentVODBaseURL})
	if err != nil {
		t.Fatal(err)
	}
	adminView, userView := publicChannel(channel, true, nil), publicChannel(channel, false, nil)
	if adminView.TencentVODAppID != appID || userView.TencentVODAppID != 0 || len(adminView.Headers) != 0 {
		t.Fatal("app ID leaked or not restored")
	}
	if _, err := channelFromRequest(mergeChannelRequest(ChannelRequest{}, channel), channel); err != nil {
		t.Fatal(err)
	}
	if _, err := channelFromRequest(ChannelRequest{Name: "test channel", BaseURL: tencentVODBaseURL}, model.ModelChannel{BaseURL: tencentVODBaseURL}); err == nil {
		t.Fatal("missing app ID accepted")
	}
}

func TestTencentVODAdminSavesModelAndResolvesTrustedScope(t *testing.T) {
	outboundtest.PublicDNS(t, "vod.tencentcloudapi.com")
	svc, _ := newChannelModelTestService(t)
	svc.dataDir = t.TempDir()
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	user := &model.User{ID: "user", Role: model.UserRoleUser}
	appID := int64(123456789)
	config := ChannelRequest{Name: "VOD test", BaseURL: tencentVODBaseURL, TencentVODAppID: &appID, APIKey: "not-a-real-id", SecretKey: "not-a-real-key"}
	if _, err := svc.CreateSystemChannel(user, config); err == nil {
		t.Fatal("regular user created a system channel")
	}
	channel, err := svc.CreateSystemChannel(admin, config)
	if err != nil {
		t.Fatal(err)
	}
	channelModel, err := svc.SaveAdminChannelModel(admin, channel.ID, "", ChannelModelRequest{
		ModelKey: "vod-test", ProviderModelKey: "vs-2.5", Capability: "video", Protocol: string(model.ChannelInterfaceTencentVODVS),
		CapabilityConfig: DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceTencentVODVS), "vs-2.5"),
		PriceTiers:       []ChannelModelPriceTierRequest{{BillingMode: "fixed_request", PriceConfigured: true}},
	})
	if err != nil {
		t.Fatal(err)
	}
	resolved, err := svc.resolveProviderConfig(providerConfig{ChannelID: channel.ID, Model: channelModel.ModelKey, BaseURL: "https://untrusted.example", tencentVODAppID: 99}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.BaseURL != tencentVODBaseURL || resolved.tencentVODAppID != appID || resolved.Model != "vs-2.5" || len(resolved.Headers) != 0 {
		t.Fatal("stored system settings did not override task-supplied settings")
	}
	contract, err := svc.ResolveSystemProxyContract(model.ChannelInterfaceTencentVODVS, channelModel.ProtocolRelease)
	if err != nil {
		t.Fatal(err)
	}
	if paths := contract.DeclaredPostPaths(); len(paths) != 0 {
		t.Fatalf("browser proxy paths unexpectedly allowed: %v", paths)
	}

	t.Run("validate frame roles before resources have provider URLs", func(t *testing.T) {
		images := []map[string]string{
			{"id": "start", "storageKey": "resource:start"},
			{"id": "end", "storageKey": "resource:end"},
		}
		metadata := map[string]any{"videoEditOperation": "image_to_video"}
		input := map[string]any{
			"mode":            "video",
			"prompt":          "镜头拉远",
			"config":          map[string]any{"channelId": channel.ID, "model": channelModel.ModelKey, "videoSeconds": "5", "vquality": "720P", "size": "adaptive"},
			"metadata":        metadata,
			"referenceImages": images,
		}
		if err := svc.ValidateTaskCapability(input); err == nil || !strings.Contains(err.Error(), "需要一张首帧") {
			t.Fatalf("two unspecified images in image mode: %v", err)
		}
		images[1]["role"] = "last_frame"
		if err := svc.ValidateTaskCapability(input); err == nil || !strings.Contains(err.Error(), "请先添加首帧") {
			t.Fatalf("last frame without a first frame: %v", err)
		}
		metadata["videoStartFrameNodeId"] = "start"
		if err := svc.ValidateTaskCapability(input); err != nil {
			t.Fatalf("valid first and last frame: %v", err)
		}
		delete(metadata, "videoStartFrameNodeId")
		delete(images[1], "role")
		metadata["videoEditOperation"] = "reference_to_video"
		if err := svc.ValidateTaskCapability(input); err != nil {
			t.Fatalf("two ordinary images in reference mode: %v", err)
		}
	})
}
