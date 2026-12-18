package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound/outboundtest"
	"yingce/backend/internal/protocol"
)

type tencentVODCreateCapture struct {
	protocol.Adapter
	spec protocol.RequestSpec
}

var errTencentVODCreateCaptured = errors.New("腾讯请求已离线捕获")

func (a *tencentVODCreateCapture) BuildCreate(ctx context.Context, input protocol.RequestContext) (protocol.RequestSpec, error) {
	spec, err := a.Adapter.BuildCreate(ctx, input)
	if err != nil {
		return protocol.RequestSpec{}, err
	}
	a.spec = spec
	return protocol.RequestSpec{}, errTencentVODCreateCaptured
}

func TestTencentVODOGCreateMapsModelParameters(t *testing.T) {
	adapter, ok := loadOfficialFallbackRegistry().Resolve(tencentVODImageProtocol)
	if !ok {
		t.Fatal("未找到官方腾讯 OG 适配器")
	}
	for _, tc := range []struct {
		model, size, resolution, pixels, version string
	}{
		{"gpt-image-2", "1024x1024", "1k", "1024x1024", "image2_low"},
		{"gpt-image-2.5-flare", "1:1", "1k", "1024x1024", "image2.5_flare_low"},
		{"gpt-image-2.5-sunburst", "16:9", "2k", "2048x1152", "image2.5_sunburst_low"},
	} {
		t.Run(tc.model, func(t *testing.T) {
			capture := &tencentVODCreateCapture{Adapter: adapter}
			input := canvasGenerationInput{Mode: "image", Prompt: "纯色圆形",
				ImageCapability: &ImageCapabilityConfig{
					Size: ImageSizeConfig{Presets: []ImageSizePreset{{Ratio: "1:1", Size: "1024x1024", Tier: "1k"}, {Ratio: "16:9", Size: "2048x1152", Tier: "2k"}}},
				},
				Config: providerConfig{ChannelID: "channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123,
					InterfaceType: tencentVODImageProtocol, Model: tc.model, Size: tc.size, ImageResolution: tc.resolution, Quality: "low",
					Count: "1", TransparentBackground: "true",
					ImageParameters: map[string]any{"size": tc.size, "imageResolution": tc.resolution, "quality": "low", "count": 1, "transparentBackground": true},
				},
			}
			_, err := runProtocolAdapterTaskWithPolicy(context.Background(), input, capture, fastVideoPollPolicy())
			if !errors.Is(err, errTencentVODCreateCaptured) {
				t.Fatalf("未能构造腾讯请求：%v", err)
			}
			body, err := json.Marshal(capture.spec.Body)
			if err != nil {
				t.Fatal(err)
			}
			for _, field := range []string{
				`"SubAppId":123`, `"ModelVersion":"` + tc.version + `"`, `"OutputImageCount":1`,
				`"Resolution":"` + strings.ToUpper(tc.resolution) + `"`, tc.pixels, "transparent",
			} {
				if !strings.Contains(string(body), field) {
					t.Fatalf("缺少 %s：%s", field, body)
				}
			}
			input.Config.ImageParameters["unmapped"] = "not supported"
			if _, err := runProtocolAdapterTaskWithPolicy(context.Background(), input, capture, fastVideoPollPolicy()); err == nil ||
				errors.Is(err, errTencentVODCreateCaptured) {
				t.Fatalf("未映射参数不应达到腾讯请求：%v", err)
			}
		})
	}
}

func TestTencentVODOGDirectRequest(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	cfg := providerConfig{ChannelID: "channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123, TransparentBackground: "true"}
	req := protocol.GenerationRequest{Model: "gpt-image-2.5-flare", Quality: "xhigh", Resolution: "2k", AspectRatio: "2048x2048", Prompt: "修改图片", ImageCount: 1,
		Images: []protocol.MediaReference{{URL: "https://media.example.com/photo.png"}, {DataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDioAAAAASUVORK5CYII=", Role: "mask"}}}
	if err := prepareTencentVODImageRequest(&cfg, &req, nil); err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(req.Extra["tencentVod"])
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{`"SubAppId":123`, `"ModelName":"OG"`, `"ModelVersion":"image2.5_flare_xhigh"`, `"Resolution":"2K"`, `"ReferenceType":"mask"`, `AdditionalParameters`, `2048x2048`, `transparent`} {
		if !strings.Contains(string(body), field) {
			t.Fatalf("missing %s: %s", field, body)
		}
	}
	req.Resolution = "1k"
	if err := prepareTencentVODImageRequest(&cfg, &req, nil); err == nil {
		t.Fatal("underpriced tier could send larger dimensions")
	}
	req.Resolution, req.Quality, req.Model = "2k", "max", "gpt-image-2"
	if err := prepareTencentVODImageRequest(&cfg, &req, nil); err == nil {
		t.Fatal("unsupported quality accepted")
	}
	req.Quality, req.ImageCount = "high", 2
	if err := prepareTencentVODImageRequest(&cfg, &req, nil); err == nil {
		t.Fatal("multiple outputs admitted to single-image billing")
	}
}

func TestTencentVODBanana3ExtendedParameters(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	adapter, ok := loadOfficialFallbackRegistry().Resolve(tencentVODImageProtocol)
	if !ok {
		t.Fatal("missing VOD image adapter")
	}
	capture := &tencentVODCreateCapture{Adapter: adapter}
	input := canvasGenerationInput{Mode: "image", Prompt: "product on a clear background", Config: providerConfig{
		ChannelID: "vod-channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123,
		InterfaceType: tencentVODImageProtocol, Model: tencentVODBanana3Model, ImageResolution: "8k", Size: "1:8", Count: "1",
		ImageParameters: map[string]any{"thinkingLevel": "high", "background": "transparent", "outputFormat": "auto"},
	}}
	input.ReferenceImages = []providerMedia{
		{URL: "https://media.example.com/front.png"},
		{URL: "https://media.example.com/back.png"},
		{URL: "https://media.example.com/left.png"},
		{URL: "https://media.example.com/right.png"},
		{URL: "https://media.example.com/full.png"},
		{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t))},
	}
	if _, err := runProtocolAdapterTaskWithPolicy(context.Background(), input, capture, fastVideoPollPolicy()); !errors.Is(err, errTencentVODCreateCaptured) {
		t.Fatalf("request was not constructed: %v", err)
	}
	wire, err := json.Marshal(capture.spec.Body)
	if err != nil {
		t.Fatal(err)
	}
	var body struct{ FileInfos []map[string]string }
	if err := json.Unmarshal(wire, &body); err != nil {
		t.Fatal(err)
	}
	if len(body.FileInfos) != len(input.ReferenceImages) {
		t.Fatalf("wrong reference image inputs: %v", body.FileInfos)
	}
	for index, file := range body.FileInfos {
		if _, present := file["Category"]; present {
			t.Fatalf("image API does not accept Category: %v", file)
		}
		if image := input.ReferenceImages[index]; image.URL != "" {
			if file["Type"] != "Url" || file["Url"] != image.URL {
				t.Fatalf("reference %d lost its URL: %v", index, file)
			}
		} else if file["Type"] != "Base64" || file["Base64"] != strings.TrimPrefix(image.DataURL, "data:image/png;base64,") {
			t.Fatalf("reference %d lost its Base64 data", index)
		}
	}
	for _, want := range []string{`"ModelName":"GG"`, `"ModelVersion":"4.0"`, `"AspectRatio":"1:8"`, `"Resolution":"8K"`, `"OutputFormat":"png"`, "AdditionalParameters", "thinkingLevel", "high", "transparent"} {
		if !strings.Contains(string(wire), want) {
			t.Fatalf("missing %s in %s", want, wire)
		}
	}
	input.Config.ImageParameters["outputFormat"] = "jpeg"
	if _, err := runProtocolAdapterTaskWithPolicy(context.Background(), input, capture, fastVideoPollPolicy()); err == nil || errors.Is(err, errTencentVODCreateCaptured) {
		t.Fatalf("transparent JPEG reached outbound request: %v", err)
	}
}

func TestTencentVODImageInlineByteLimit(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	inlineImage := func(size int) protocol.MediaReference {
		return protocol.MediaReference{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(make([]byte, size))}
	}
	reference := inlineImage(3_500_000)
	largerImage := inlineImage(3_500_001)
	urlImage := protocol.MediaReference{URL: "https://media.example.com/photo.png"}
	for _, model := range []string{"gpt-image-2", tencentVODBanana3Model} {
		t.Run(model, func(t *testing.T) {
			cfg := providerConfig{ChannelID: "channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123}
			req := protocol.GenerationRequest{Model: model, Images: []protocol.MediaReference{reference, reference, urlImage}}
			if err := prepareTencentVODImageRequest(&cfg, &req, nil); err != nil {
				t.Fatalf("exact decoded limit with a URL reference must pass: %v", err)
			}
			req.Images[1] = largerImage
			if model == "gpt-image-2" {
				req.Images[1].Role = "mask"
			}
			if err := prepareTencentVODImageRequest(&cfg, &req, nil); err == nil || !strings.Contains(err.Error(), "合计不能超过 7 MB") {
				t.Fatalf("combined size of 7 MB + 1 byte must fail: %v", err)
			}
		})
	}
}

type tencentVODImagePollFailure struct {
	tencentVODCreateCapture
	err      error
	poll     protocol.PollContext
	pollSpec protocol.RequestSpec
}

var errTencentVODPollCaptured = errors.New("腾讯回查请求已离线捕获")

func (a *tencentVODImagePollFailure) BuildPoll(ctx context.Context, input protocol.PollContext) (protocol.RequestSpec, error) {
	a.poll = input
	if a.err != nil {
		return protocol.RequestSpec{}, a.err
	}
	spec, err := a.Adapter.BuildPoll(ctx, input)
	if err != nil {
		return protocol.RequestSpec{}, err
	}
	a.pollSpec = spec
	return protocol.RequestSpec{}, errTencentVODPollCaptured
}

func TestTencentVODImageDefersTransientPollFailures(t *testing.T) {
	adapter, ok := loadOfficialFallbackRegistry().Resolve(tencentVODImageProtocol)
	if !ok {
		t.Fatal("missing VOD image adapter")
	}
	const taskID = "accepted-image-task"
	ctx := context.WithValue(t.Context(), providerAnalyticsKey{}, providerAnalyticsContext{ProviderRequestID: taskID})
	input := canvasGenerationInput{Mode: "image", Config: providerConfig{
		ChannelID: "channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123, InterfaceType: tencentVODImageProtocol,
	}}
	for _, tc := range []struct {
		name  string
		err   error
		delay time.Duration
	}{
		{"unavailable", providerHTTPError{StatusCode: http.StatusServiceUnavailable}, detachedProviderPollDelay},
		{"rate limited", providerHTTPError{StatusCode: http.StatusTooManyRequests, RetryAfter: time.Minute}, time.Minute},
		{"interrupted", io.ErrUnexpectedEOF, detachedProviderPollDelay},
		{"unauthorized", providerHTTPError{StatusCode: http.StatusUnauthorized}, 0},
		{"not found", providerHTTPError{StatusCode: http.StatusNotFound}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			poller := &tencentVODImagePollFailure{tencentVODCreateCapture: tencentVODCreateCapture{Adapter: adapter}, err: tc.err}
			_, err := runProtocolAdapterTaskWithPolicy(ctx, input, poller, videoPollPolicy{})
			if poller.poll.TaskID != taskID || !errors.Is(err, tc.err) {
				t.Fatalf("poll task = %q, err = %v, want original task and error %v", poller.poll.TaskID, err, tc.err)
			}
			var pending providerStatePendingError
			if errors.As(err, &pending) != (tc.delay > 0) || (tc.delay > 0 && (!pending.Detached || pending.TaskID != taskID || pending.PollDelay != tc.delay)) {
				t.Fatalf("pending = %+v, want delay %v with original task ID", pending, tc.delay)
			}
		})
	}
}

func TestTencentVODImageResumesOriginalTaskAfterPollFailure(t *testing.T) {
	outboundtest.PublicDNS(t, "vod.tencentcloudapi.com")
	service, db := newMediaRecoveryTestService(t)
	const providerTaskID = "accepted-image-task"
	channel := model.ModelChannel{
		ID: "vod-channel", Scope: model.ChannelScopeSystem, Enabled: true, BaseURL: tencentVODBaseURL,
		HeadersJSON: `[{"name":"` + tencentVODAppIDHeader + `","value":"123"}]`,
	}
	channelModel := model.ChannelModel{
		ID: "vod-image-model", ChannelID: channel.ID, ModelKey: tencentVODBanana3Model, Capability: "image", Protocol: tencentVODImageProtocol, Enabled: true,
	}
	for _, item := range []any{&channel, &channelModel} {
		if err := db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
	config := providerConfig{ChannelID: channel.ID, Model: channelModel.ModelKey, InterfaceType: tencentVODImageProtocol}
	task := seedMediaTask(t, db, config)
	if err := service.repo.UpdateTaskProviderState(task.ID, providerTaskID, "accepted", nil); err != nil {
		t.Fatal(err)
	}
	task.ProviderRequestID = providerTaskID
	config, err := service.resolveProviderConfig(config, task)
	if err != nil {
		t.Fatal(err)
	}
	adapter, ok := config.registry.Resolve(tencentVODImageProtocol)
	if !ok {
		t.Fatal("missing VOD image adapter")
	}
	input := canvasGenerationInput{Mode: "image", Config: config}
	poller := &tencentVODImagePollFailure{
		tencentVODCreateCapture: tencentVODCreateCapture{Adapter: adapter},
		err:                     providerHTTPError{StatusCode: http.StatusServiceUnavailable},
	}
	_, err = runProtocolAdapterTaskWithPolicy(withProviderAnalytics(t.Context(), service, *task), input, poller, videoPollPolicy{})
	var pending providerStatePendingError
	if !errors.As(err, &pending) || !service.shouldDeferProviderTask(*task, task.InputJSON, err) {
		t.Fatalf("accepted task must stay eligible for polling after a 503: %v", err)
	}
	if err := service.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, pending.Stage, pending.PollDelay); err != nil {
		t.Fatal(err)
	}
	if claimed, err := service.repo.ClaimNextTask("worker-b", time.Minute); err != nil || claimed != nil {
		t.Fatalf("task must wait until its next poll: claimed=%v err=%v", claimed, err)
	}
	if err := db.Model(task).Update("next_poll_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	claimed, err := service.repo.ClaimNextTask("worker-b", time.Minute)
	if err != nil || claimed == nil || claimed.ID != task.ID || claimed.ProviderRequestID != providerTaskID {
		t.Fatalf("second worker must reclaim the accepted task: claimed=%v err=%v", claimed, err)
	}
	poller.err = nil
	_, err = runProtocolAdapterTaskWithPolicy(withProviderAnalytics(t.Context(), service, *claimed), input, poller, videoPollPolicy{})
	if !errors.Is(err, errTencentVODPollCaptured) || poller.spec.Method != "" {
		t.Fatalf("resumed task must send only a poll request: %v", err)
	}
	wire, err := json.Marshal(poller.pollSpec.Body)
	if err != nil {
		t.Fatal(err)
	}
	var body struct{ TaskId string }
	if err := json.Unmarshal(wire, &body); err != nil || body.TaskId != providerTaskID || poller.pollSpec.Headers["X-TC-Action"] != "DescribeTaskDetail" {
		t.Fatalf("unexpected resumed poll: %s, %v", wire, err)
	}
	state, err := adapter.ParsePoll(t.Context(), poller.poll, []byte(`{"Response":{"AigcImageTask":{"Status":"FINISH","ErrCode":0,"Output":{"FileInfos":[{"FileUrl":"https://media.example.com/result.png"}]}}}}`))
	if err != nil || state.TaskID != providerTaskID || state.Status != protocol.StatusSucceeded || state.Result == nil || len(state.Result.Images) != 1 {
		t.Fatalf("failed to parse completed result for the original task: %+v, %v", state, err)
	}
}

func TestTencentVODOGSourceCatalogPresets(t *testing.T) {
	total := 0
	for priceTier, sizes := range tencentVODImagePriceSizes {
		for _, size := range sizes {
			w, h, _, err := tencentVODImageSize(size)
			if err != nil || tencentVODImagePriceTier(w, h) != priceTier {
				t.Fatalf("%s preset %s cannot be sent: %v", priceTier, size, err)
			}
			total++
		}
	}
	if total != 45 {
		t.Fatalf("expected source's 45 presets, got %d", total)
	}
}

func TestTencentVODOGRejectsEmptyMask(t *testing.T) {
	outboundtest.PublicDNS(t, "media.example.com")
	input := canvasGenerationInput{Mode: "image", Prompt: "edit", Mask: &providerMedia{},
		Config:          providerConfig{ChannelID: "channel", BaseURL: tencentVODBaseURL, tencentVODAppID: 123, InterfaceType: tencentVODImageProtocol, Model: "gpt-image-2"},
		ReferenceImages: []providerMedia{{URL: "https://media.example.com/photo.png"}}}
	request := protocolRequestFromInput(input)
	if err := prepareTencentVODImageRequest(&input.Config, &request, nil); err == nil {
		t.Fatal("an empty mask must not become an unmasked request")
	}
}
