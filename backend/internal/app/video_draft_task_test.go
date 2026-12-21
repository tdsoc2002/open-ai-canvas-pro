package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"yingce/backend/internal/model"
)

func TestFinalizeCompactedVideoDraft(t *testing.T) {
	svc, db := newChannelModelTestService(t)
	raw := `{"mode":"video","metadata":{"videoDraft":true},"config":{"model":"secret-model","videoSeconds":"4","vquality":"480p","videoWatermark":"false","videoGenerateAudio":"true","size":"16:9"}}`
	source := model.Task{ID: "draft", UserID: "owner", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded, ProviderRequestID: "upstream", Operation: "text_to_video", InputJSON: projectTaskInputJSON(raw, true), ProtocolBindingJSON: `{"channelId":"channel","channelModelId":"key","providerId":"td","packageSHA256":"digest","upstreamModel":"model"}`}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	config := map[string]any{"vquality": "1080p", "videoSeconds": "30", "size": "9:16"}
	metadata := map[string]any{"videoDraftSourceTaskId": source.ID, "videoDraftProviderTaskId": "forged"}
	input := map[string]any{"mode": "video", "metadata": metadata, "config": config, "referenceVideos": []any{"injected"}}
	req := &CreateTaskRequest{Type: source.Type, ProjectID: source.ProjectID}
	binding, err := svc.prepareVideoDraftTask(source.UserID, req, input)
	if err != nil {
		t.Fatal(err)
	}
	if binding.Digest != "digest" || metadata["videoDraftProviderTaskId"] != "upstream" || req.Operation != "text_to_video" || input["referenceVideos"] != nil || config["model"] != nil {
		t.Fatal("source binding was not preserved")
	}
	data, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}
	var decoded providerConfig
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.VQuality != "1080p" || decoded.Size != "16:9" || decoded.VideoSeconds != "4" || decoded.VideoGenerateAudio != "true" || decoded.VideoWatermark != "false" {
		t.Fatalf("wrong draft settings %s", data)
	}
	req.ProjectID = "other"
	if _, err := svc.prepareVideoDraftTask(source.UserID, req, input); err == nil {
		t.Fatal("accepted draft from another project")
	}
}

func TestFinalizeCompactedVideoDraftReferenceBilling(t *testing.T) {
	svc, db, channel, channelModel, _ := newVideoTokenQuoteFixture(t)
	const provider = model.ChannelInterfaceVolcengineArkSeedance25
	const upstream = "doubao-seedance-2-5-260628"
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", t.TempDir())
	runtime, err := newPluginRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc.pluginRuntime = runtime
	name := string(provider) + ".yingce-plugin"
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", name))
	if err != nil {
		t.Fatal(err)
	}
	release, err := runtime.install(data, name)
	if err != nil {
		t.Fatal(err)
	}
	profile := DefaultModelCapabilityConfigForModel(string(provider), upstream)
	profile.Video.Resolutions = append(profile.Video.Resolutions, "4k")
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", channelModel.ID).Updates(map[string]any{
		"protocol": provider, "provider_model_key": upstream, "protocol_release": release.SHA256,
		"capability_config_json": mustEncodeModelCapabilityConfig(t, profile), "reference_video_billing": true,
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ChannelModelPriceTier{}).Where("channel_model_id = ?", channelModel.ID).Updates(map[string]any{
		"provider_model_key": upstream, "reference_video_output_token_price_microcredits": 32_000_000,
	}).Error; err != nil {
		t.Fatal(err)
	}
	connection, err := svc.protocolConnectionRef(&channel)
	if err != nil {
		t.Fatal(err)
	}
	binding, err := json.Marshal(taskProtocolBinding{
		ChannelID: channel.ID, ChannelModelID: channelModel.ID, ConnectionRef: connection,
		ProviderID: string(provider), UpstreamModel: upstream, Digest: release.SHA256,
	})
	if err != nil {
		t.Fatal(err)
	}
	raw := `{"mode":"video","metadata":{"videoDraft":true},
		"config":{"videoSeconds":"4","vquality":"480p","size":"16:9","videoGenerateAudio":"true","apiKey":"private"},
		"referenceVideos":[{"storageKey":"resource:clip","durationMs":4100,"url":"https://example.com/?sign=private","name":"private"}],
		"referenceImages":[{"url":"/api/resources/img-1/file?sign=private"}],
		"referenceAudios":[{"storageKey":"resource:voice?sign=private"}]}`
	stored := projectTaskInputJSON(raw, true)
	if strings.Contains(stored, "private") || publicTaskInputJSON(stored) != publicTaskInputJSON(raw) || projectTaskInputJSON(stored, true) != stored {
		t.Fatal("draft projection exposed private data or changed on a second pass")
	}
	regular := strings.Replace(raw, `"videoDraft":true`, `"videoDraft":false`, 1)
	if projectTaskInputJSON(regular, true) != publicTaskInputJSON(regular) {
		t.Fatal("non-draft retained reference data")
	}
	source := model.Task{
		ID: "draft", UserID: "quote-user", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded,
		ProviderRequestID: "upstream", Operation: "reference_to_video", InputJSON: stored,
		ProtocolBindingJSON: string(binding),
	}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	req := &CreateTaskRequest{Type: source.Type, ProjectID: source.ProjectID}
	input := map[string]any{
		"mode": "video", "config": map[string]any{"vquality": "1080p", "providerModelKey": upstream},
		"metadata":        map[string]any{"videoDraftSourceTaskId": source.ID},
		"referenceVideos": []any{map[string]any{"storageKey": "resource:other", "durationMs": 1}},
	}
	if _, err := svc.prepareVideoDraftTask(source.UserID, req, input); err != nil {
		t.Fatal(err)
	}
	intent := ModelRequestIntentFromTaskInput(input, req.Type, req.Operation)
	if intent.Inputs["video"] != 1 || intent.Inputs["image"] != 1 || intent.Inputs["audio"] != 1 || referenceVideoResourceID(input["referenceVideos"].([]any)[0].(map[string]any)) != "clip" {
		t.Fatal("original references were lost or replaced")
	}
	estimate := estimateTaskBillingTokens(input, "video")
	if estimate.Err != nil || estimate.Video == nil || estimate.Video.ReferenceDurationEstimated || estimate.Video.ReferenceSeconds != 4.1 || estimate.Video.FormulaTokens != 393_660 {
		t.Fatalf("wrong final token estimate: %#v, %v", estimate.Video, estimate.Err)
	}
	order, err := svc.newBillingOrderWithPriceTier(source.UserID, "task", "final", channel.ID, channelModel.ModelKey, "video", "test", 4, estimate, "", intent)
	if err != nil {
		t.Fatal(err)
	}
	if !order.ReferenceVideoBilled || order.ReferenceVideoCount != 1 || order.ReferenceVideoMillis != 4100 || order.OutputTokenPriceMicrocredits != 32_000_000 || order.Quantity != 433_026 {
		t.Fatalf("wrong reference order: %#v", order)
	}
	request := ChannelModelQuoteRequest{
		ChannelID: channel.ID, ModelKey: channelModel.ModelKey, CanvasID: "other", VideoDraftSourceTaskID: source.ID,
		Intent: ModelRequestIntent{Capability: "video", Options: map[string]any{"vquality": "1080p"}},
	}
	if _, err := svc.QuoteChannelModel(source.UserID, request); err == nil || !strings.Contains(err.Error(), "当前画布") {
		t.Fatalf("expected draft canvas check before quoting, got %v", err)
	}
	request.CanvasID = source.ProjectID
	request.Intent = ModelRequestIntent{
		Capability: "video", Operation: "text_to_video", Inputs: map[string]int{"video": 1}, ReferenceVideoDurationsMs: []int64{1},
		Options: map[string]any{"vquality": "1080p", "size": "9:16", "videoSeconds": 12, "videoGenerateAudio": false},
	}
	quote, err := svc.QuoteChannelModel(source.UserID, request)
	if err != nil {
		t.Fatal(err)
	}
	if quote.AmountMicrocredits != order.ReservedAmountMicrocredits || quote.Quantity != order.Quantity ||
		quote.ReferenceVideo == nil || !quote.ReferenceVideo.Billed || quote.ReferenceVideo.ReferenceSeconds != 4.1 ||
		quote.VideoTokenEstimate == nil || quote.VideoTokenEstimate.OutputWidth != 1920 {
		t.Fatalf("draft quote did not match the original billing inputs: %#v", quote)
	}
	request.Intent = ModelRequestIntent{Capability: "video", Options: map[string]any{"vquality": "4k"}}
	quote, err = svc.QuoteChannelModel(source.UserID, request)
	if err != nil || quote.Quantity != 4*order.Quantity {
		t.Fatalf("4k upgrade quote: %#v, %v", quote, err)
	}
	for _, options := range []map[string]any{nil, {"vquality": ""}, {"vquality": "480p"}, {"vquality": "720p"}} {
		request.Intent.Options = options
		if _, err := svc.QuoteChannelModel(source.UserID, request); err == nil {
			t.Fatalf("accepted invalid upgrade options %v", options)
		}
	}
	request.Intent.Options = map[string]any{"vquality": "1080p"}
	if err := db.Model(&channel).Update("base_url", "https://changed.invalid").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.QuoteChannelModel(source.UserID, request); err == nil || !strings.Contains(err.Error(), "已变化") {
		t.Fatalf("expected changed connection to invalidate draft, got %v", err)
	}
	if result := db.Delete(&source); result.Error != nil || result.RowsAffected != 1 {
		t.Fatalf("expected the original draft to remain after quoting: %v", result.Error)
	}
	assertVideoQuoteHasNoFinancialWrites(t, db)
}

func TestFinalizeVideoDraftKeepsBillableReferencesPrivate(t *testing.T) {
	svc, db := newChannelModelTestService(t)
	raw := `{"mode":"video","metadata":{"videoDraft":true},"config":{"videoSeconds":"5","vquality":"480p","size":"16:9"},
		"referenceImages":[{"url":"https://example.com/frame"}],
		"referenceVideos":[{"storageKey":"resource:clip","durationMs":2300,"url":"https://example.com/clip","name":"private"}],
		"referenceAudios":[{"url":"https://example.com/voice"}]}`
	source := model.Task{
		ID: "draft", UserID: model.TeamContentKey("review"), ProjectID: "board", Type: "canvas_video",
		Status: model.TaskStatusSucceeded, ProviderRequestID: "upstream", Operation: "reference_to_video",
		InputJSON: projectTaskInputJSON(raw, true), RouteID: "private-route",
		ProtocolBindingJSON: `{"channelId":"channel","channelModelId":"key","providerId":"td","packageSHA256":"digest","upstreamModel":"model"}`,
	}
	if projectTaskInputJSON(source.InputJSON, true) != source.InputJSON {
		t.Fatal("再次压缩不应改变样片计价条件")
	}
	if strings.Contains(source.InputJSON, "example.com") || strings.Contains(source.InputJSON, "private") ||
		strings.Contains(taskForOutput(source).InputJSON, "referenceVideos") {
		t.Fatal("样片存储或输出泄漏了原始参考素材")
	}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	input := map[string]any{
		"mode": "video", "metadata": map[string]any{"videoDraftSourceTaskId": source.ID},
		"config": map[string]any{"vquality": "1080p"}, "referenceVideos": []any{map[string]any{"storageKey": "resource:forged"}},
	}
	req := &CreateTaskRequest{Type: source.Type, teamCanvasID: source.ProjectID, contentOwnerID: model.TeamContentKey("other")}
	if _, err := svc.prepareVideoDraftTask("member", req, input); err == nil {
		t.Fatal("不应允许跨团队复用样片")
	}
	req.contentOwnerID = source.UserID
	if _, err := svc.prepareVideoDraftTask("member", req, input); err != nil {
		t.Fatal(err)
	}
	intent := ModelRequestIntentFromTaskInput(input, req.Type, req.Operation)
	selector := skuSelectorForIntent(intent)
	usage := referenceVideoUsageFromInput(input)
	if selector["operation"] != "video_to_video" || selector["imageCount"] != "1" || intent.Inputs["audio"] != 1 ||
		usage.Count != 1 || !usage.RecordedKnown || usage.RecordedMillis != 2300 {
		t.Fatalf("样片转正丢失原始计费条件: selector=%v inputs=%v videoMs=%d", selector, intent.Inputs, usage.RecordedMillis)
	}
	video := input["referenceVideos"].([]any)[0].(map[string]any)
	if referenceVideoResourceID(video) != "clip" {
		t.Fatal("按秒计费必须能读取原参考视频进行实测")
	}
	data, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	public := publicTaskInputJSON(string(data))
	if strings.Contains(public, "private-route") || strings.Contains(public, "upstream") || strings.Contains(public, "resource:clip") {
		t.Fatal("成片任务泄漏了内部路由或参考信息")
	}
}

func TestVideoDraftCompactionPreservesFrameRoles(t *testing.T) {
	for _, raw := range []string{
		`{"mode":"video","metadata":{"videoDraft":true,"videoEditOperation":"first_last_frame"},"referenceImages":[{"role":"first_frame"},{"role":"last_frame"}]}`,
		`{"mode":"video","metadata":{"videoDraft":true,"videoEditOperation":"image_to_video","videoStartFrameNodeId":"a","videoEndFrameNodeId":"b"},"referenceImages":[{"id":"a"},{"id":"b"}]}`,
	} {
		encoded := projectTaskInputJSON(raw, true)
		var input canvasGenerationInput
		if err := json.Unmarshal([]byte(encoded), &input); err != nil {
			t.Fatal(err)
		}
		if len(input.ReferenceImages) != 2 || input.ReferenceImages[0].Role != "first_frame" || input.ReferenceImages[1].Role != "last_frame" {
			t.Fatalf("丢失首尾帧角色: %s", encoded)
		}
		if err := validateVideoReferenceCombination(&VideoCapabilityConfig{}, input); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFinalizeDraftWithoutOriginalVideoEvidence(t *testing.T) {
	svc, db := newMediaRecoveryTestService(t)
	source := model.Task{
		ID: "draft", UserID: "owner", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded,
		Operation: "reference_to_video", BillingOrderID: "order", ProviderRequestID: "upstream",
		InputJSON:           `{"mode":"video","metadata":{"videoDraft":true},"generationParameters":{"videoSeconds":5,"vquality":"480p"}}`,
		ProtocolBindingJSON: `{"channelId":"channel","channelModelId":"key","providerId":"td","packageSHA256":"digest","upstreamModel":"model"}`,
	}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	order := model.BillingOrder{ID: source.BillingOrderID, TaskID: source.ID, UserID: source.UserID, ReferenceVideoCount: 1, ReferenceVideoMillis: 2300}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	req := &CreateTaskRequest{Type: source.Type, ProjectID: source.ProjectID}
	input := map[string]any{"mode": "video", "metadata": map[string]any{"videoDraftSourceTaskId": source.ID}, "config": map[string]any{"vquality": "1080p"}}
	if _, err := svc.prepareVideoDraftTask(source.UserID, req, input); err == nil || !strings.Contains(err.Error(), "参考视频") {
		t.Fatalf("旧样片不应按不含参考视频的价格提交: %v", err)
	}
}
