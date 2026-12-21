package app

import (
	"encoding/json"
	"testing"

	"yingce/backend/internal/model"
)

func TestValidateVideoProcessingConfig(t *testing.T) {
	valid := []*VideoProcessingConfig{
		nil,
		{FPSPolicy: VideoProcessingFPSKeepSource},
		{FPSPolicy: VideoProcessingFPSUserSelect, FPSOptions: []int{30, 60, 120}, MaxSourceSeconds: 120},
	}
	for _, value := range valid {
		if err := validateVideoProcessingConfig(value, VideoProcessingOperationEnhance); err != nil {
			t.Fatalf("validateVideoProcessingConfig(%#v) = %v", value, err)
		}
	}
	invalid := []*VideoProcessingConfig{
		{FPSPolicy: "auto"},
		{FPSPolicy: VideoProcessingFPSKeepSource, FPSOptions: []int{30}},
		{FPSPolicy: VideoProcessingFPSUserSelect},
		{FPSPolicy: VideoProcessingFPSUserSelect, FPSOptions: []int{10}},
		{FPSPolicy: VideoProcessingFPSUserSelect, FPSOptions: []int{30, 30}},
		{FPSPolicy: VideoProcessingFPSKeepSource, MaxSourceSeconds: DefaultVideoProcessingMaxSourceSeconds + 1},
	}
	for _, value := range invalid {
		if err := validateVideoProcessingConfig(value, VideoProcessingOperationEnhance); err == nil {
			t.Fatalf("validateVideoProcessingConfig(%#v) accepted invalid config", value)
		}
	}
}

func TestNormalizeVideoProcessingOptionsKeepSourceDropsFPS(t *testing.T) {
	options := map[string]any{"fps": 60, "bitrate_level": "HIGH", "bitrate": "", "unknown": "x"}
	fps, err := normalizeVideoProcessingOptions(&VideoProcessingConfig{FPSPolicy: VideoProcessingFPSKeepSource}, options, 59.94)
	if err != nil {
		t.Fatal(err)
	}
	if fps != 59.94 || videoFPSBand(fps) != "le60" {
		t.Fatalf("source fps %v should stay in le60", fps)
	}
	if _, ok := options["fps"]; ok {
		t.Fatalf("keep_source must not send fps: %#v", options)
	}
	if options["bitrate_level"] != "high" || options["bitrate"] != nil || options["unknown"] != nil {
		t.Fatalf("options = %#v", options)
	}
}

func TestNormalizeVideoProcessingOptionsUserSelect(t *testing.T) {
	processing := &VideoProcessingConfig{FPSPolicy: VideoProcessingFPSUserSelect, FPSOptions: []int{30, 60, 120}}
	options := map[string]any{"fps": float64(60), "bitrate": float64(8000)}
	fps, err := normalizeVideoProcessingOptions(processing, options, 29.97)
	if err != nil {
		t.Fatal(err)
	}
	if fps != 60 || options["fps"] != 60 || options["bitrate"] != 8000 {
		t.Fatalf("fps = %v, options = %#v", fps, options)
	}
	for _, bad := range []map[string]any{{}, {"fps": 45}, {"fps": 60, "bitrate": 5}, {"fps": 60, "bitrate_level": "ultra"}} {
		if _, err := normalizeVideoProcessingOptions(processing, bad, 29.97); err == nil {
			t.Fatalf("accepted invalid options %#v", bad)
		}
	}
}

func TestVideoFPSBand(t *testing.T) {
	cases := map[float64]string{0: "", 24: "le30", 30: "le30", 30.5: "le60", 60: "le60", 61: "le120", 120: "le120", 121: ""}
	for fps, want := range cases {
		if got := videoFPSBand(fps); got != want {
			t.Fatalf("videoFPSBand(%v) = %q, want %q", fps, got, want)
		}
	}
}

func TestVideoEnhancementActualRateUsesOutputShortEdgeAndFPS(t *testing.T) {
	rates := []model.VideoEnhancementRate{
		{TierID: "720-le30", Selector: map[string]string{"vquality": "720p", "fpsBand": "le30"}},
		{TierID: "1080-le60", Selector: map[string]string{"vquality": "1080p", "fpsBand": "le60"}},
		{TierID: "6k-le30", Selector: map[string]string{"vquality": "3456p", "fpsBand": "le30"}},
		{TierID: "8k-le30", Selector: map[string]string{"vquality": "4320p", "fpsBand": "le30"}},
	}
	resolution := videoEnhancementOutputResolution(800, 1920)
	rate := videoEnhancementActualRate(rates, resolution, 59.94, 16_030)
	if rate == nil || rate.TierID != "1080-le60" {
		t.Fatalf("output matched rate %#v", rate)
	}
	if rate := videoEnhancementActualRate(rates, resolution, 0, 16_030); rate != nil {
		t.Fatalf("unknown output fps matched rate %#v", rate)
	}
	for _, output := range []struct {
		width, height int
		tier          string
	}{{6144, 3456, "6k-le30"}, {4320, 7680, "8k-le30"}} {
		rate := videoEnhancementActualRate(rates, videoEnhancementOutputResolution(output.width, output.height), 30, 16_030)
		if rate == nil || rate.TierID != output.tier {
			t.Fatalf("%dx%d output matched %#v; want %s", output.width, output.height, rate, output.tier)
		}
	}
}

func TestValidateVideoProcessingSourceSize(t *testing.T) {
	for _, size := range [][2]int{{854, 480}, {1920, 1080}, {1080, 1920}, {0, 0}} {
		if err := validateVideoProcessingSourceSize(size[0], size[1], VolcengineMediaKitEnhanceVideoProtocol); err != nil {
			t.Fatalf("size %v rejected: %v", size, err)
		}
	}
	for _, size := range [][2]int{{640, 320}, {2560, 1440}, {2000, 1000}} {
		if err := validateVideoProcessingSourceSize(size[0], size[1], VolcengineMediaKitEnhanceVideoProtocol); err == nil {
			t.Fatalf("size %v accepted", size)
		}
	}
	if err := validateVideoProcessingSourceSize(1440, 2560, volcengineMediaKitEnhanceFastProtocol); err != nil {
		t.Fatalf("2K source rejected for fast enhancement: %v", err)
	}
}

func TestTencentEraseQuoteUsesMeasuredSource(t *testing.T) {
	requireFFmpegTools(t)
	svc, db := newMediaRecoveryTestService(t)
	admin, channel := seedTencentMPSImageUpscaleChannel(t, svc, db)
	req := ChannelModelRequest{
		ModelKey: "mps-erase", ProviderModelKey: "101", Capability: "video", Protocol: tencentMPSEraseProtocol,
		CapabilityConfig: DefaultModelCapabilityConfig(tencentMPSEraseProtocol),
	}
	for resolution, price := range map[string]int64{"720p": 1_000_000, "1080p": 2_000_000, "1440p": 4_000_000, "2160p": 4_000_000} {
		req.PriceTiers = append(req.PriceTiers, ChannelModelPriceTierRequest{
			Selector:    map[string]string{"operation": VideoProcessingOperationEraseSubtitles, "vquality": resolution},
			BillingMode: "per_second", UnitPriceMicrocredits: price, PriceConfigured: true,
		})
	}
	if _, err := svc.SaveAdminChannelModel(admin, channel.ID, "", req); err != nil {
		t.Fatal(err)
	}
	quoteReq := ChannelModelQuoteRequest{
		ChannelID: channel.ID, ModelKey: req.ModelKey,
		Intent: ModelRequestIntent{Capability: "video", Operation: VideoProcessingOperationEraseSubtitles,
			Inputs: map[string]int{"video": 1}, Options: map[string]any{"vquality": "720p", "videoSeconds": 99}},
	}
	if _, err := svc.QuoteChannelModel(admin.ID, quoteReq); err == nil {
		t.Fatal("accepted a quote without a source video")
	}
	for _, tc := range []struct {
		width, height int
		price         int64
	}{{1280, 720, 1_000_000}, {722, 1280, 2_000_000}, {1920, 1082, 4_000_000}} {
		quoteReq.SourceVideoResourceID = seedLocalVideoResource(t, svc, admin.ID, tc.width, tc.height, nil).ID
		q, err := svc.QuoteChannelModel(admin.ID, quoteReq)
		if err != nil || q.AmountMicrocredits != tc.price || q.Estimated {
			t.Fatalf("%dx%d: quote = %+v, err = %v", tc.width, tc.height, q, err)
		}
		preparation := &creationTaskPreparation{}
		task, err := svc.CreateTask(admin.ID, CreateTaskRequest{
			Type: "canvas_video", Operation: VideoProcessingOperationEraseSubtitles, creationPrepare: preparation,
			Input: map[string]any{
				"mode":            "video",
				"config":          map[string]any{"channelId": channel.ID, "model": req.ModelKey, "videoSeconds": "99", "vquality": "720p"},
				"referenceVideos": []any{map[string]any{"storageKey": "resource:" + quoteReq.SourceVideoResourceID}},
			},
		})
		if err != nil {
			t.Fatalf("%dx%d: task admission: %v", tc.width, tc.height, err)
		}
		var input canvasGenerationInput
		if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
			t.Fatal(err)
		}
		if input.Config.VideoSeconds != "1" || preparation.Order == nil || preparation.Order.AmountMicrocredits != q.AmountMicrocredits {
			t.Fatalf("%dx%d: admitted task does not match measured duration and quote", tc.width, tc.height)
		}
	}
}

func TestSystemVideoTaskAcceptsNumericDurationAndBooleanAudio(t *testing.T) {
	svc, _, args := agentMediaFixture(t)
	task, err := svc.CreateTask("user", CreateTaskRequest{
		Type: "canvas_video", Operation: "text_to_video", Prompt: "山水", creationPrepare: &creationTaskPreparation{},
		Input: map[string]any{
			"mode":              "video",
			"config":            map[string]any{"channelId": args.ChannelID, "model": args.ChannelModelKey, "videoSeconds": "8", "videoGenerateAudio": "false"},
			"capabilityOptions": map[string]any{"videoSeconds": 5, "videoGenerateAudio": true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		t.Fatal(err)
	}
	if input.Config.VideoSeconds != "5" || input.Config.VideoGenerateAudio != "true" {
		t.Fatalf("duration = %q, audio = %q", input.Config.VideoSeconds, input.Config.VideoGenerateAudio)
	}
}

func TestFPSBandSelectsVideoPriceTier(t *testing.T) {
	channelModel := model.ChannelModel{PriceTiers: []model.ChannelModelPriceTier{
		{ID: "1080-le30", SelectorJSON: `{"vquality":"1080p","fpsBand":"le30"}`, BillingMode: "per_second", Enabled: true, PriceConfigured: true},
		{ID: "1080-le60", SelectorJSON: `{"vquality":"1080p","fpsBand":"le60"}`, BillingMode: "per_second", Enabled: true, PriceConfigured: true},
	}}
	intent := ModelRequestIntent{Capability: "video", Inputs: map[string]int{"video": 1}, Options: map[string]any{"vquality": "1080p", "fpsBand": "le60", "videoSeconds": 5}}
	tier := channelModelPriceTierForIntent(channelModel, intent)
	if tier == nil || tier.ID != "1080-le60" {
		t.Fatalf("tier = %#v, want 1080-le60", tier)
	}
}

func TestEnhanceOperationKeepsOwnPriceSelector(t *testing.T) {
	selector := skuSelectorForIntent(ModelRequestIntent{Capability: "video", Operation: VideoProcessingOperationEnhance, Inputs: map[string]int{"video": 1}, Options: map[string]any{"vquality": "1080p", "fpsBand": "le60"}})
	if selector["operation"] != VideoProcessingOperationEnhance || selector["fpsBand"] != "le60" || selector["vquality"] != "1080p" {
		t.Fatalf("selector = %#v", selector)
	}
	ordinary := skuSelectorForIntent(ModelRequestIntent{Capability: "video", Operation: "reference_to_video", Inputs: map[string]int{"video": 1}})
	if ordinary["operation"] != "video_to_video" {
		t.Fatalf("ordinary video reference selector = %#v", ordinary)
	}
}
