// 管理端「测试模型」：按能力构造最小测试请求并真实调用一次上游。

package app

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type adminModelTestChannelKey struct{}

func (s *Service) TestAdminChannelModel(ctx context.Context, actor *model.User, channelID string, req ChannelModelRequest) (*AdminChannelModelTestResult, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	channel, err := s.adminSystemChannel(channelID)
	if err != nil {
		return nil, err
	}
	release, err := selectModelRelease(s.protocolRegistry(), req.Protocol, req.ProtocolRelease, true)
	if err != nil {
		return nil, err
	}
	modelKey, providerModelKey, capability, protocol, err := normalizeChannelModelContractWithRegistry(release.Registry, channel, req)
	if err != nil {
		return nil, err
	}
	if isTencentMPSProtocol(string(protocol)) {
		return nil, BadAuthRequest("腾讯云 MPS 需要源素材，请在画布的对应节点上测试")
	}
	profile, err := NormalizeModelCapabilityConfigForModel(capability, string(protocol), providerModelKey, req.CapabilityConfig, release.Registry)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(channel.BaseURL) == "" || strings.TrimSpace(channel.APIKey) == "" {
		return nil, BadAuthRequest("请先在渠道中配置 Base URL 和 API Key")
	}
	if _, err := ValidateOutboundURLWithProxy(channel.BaseURL, channel.ProxyURL); err != nil {
		return nil, err
	}
	headers, err := ParseOutboundHeadersJSON(channel.HeadersJSON)
	if err != nil {
		return nil, err
	}
	var tencentVODAppID int64
	if isTencentVODProtocol(string(protocol)) {
		headers, tencentVODAppID, err = splitTencentVODChannelHeaders(headers)
		if err != nil {
			return nil, err
		}
	}

	prompt := map[string]string{
		"text":  "Reply with OK.",
		"image": "A simple gray circle on a white background.",
		"video": "A static gray circle on a white background.",
		"audio": "Model test.",
	}[capability]
	input := canvasGenerationInput{
		Mode:   capability,
		Prompt: prompt,
		Config: providerConfig{
			ChannelID:          channel.ID,
			APIFormat:          channel.APIFormat,
			InterfaceType:      string(protocol),
			BaseURL:            channel.BaseURL,
			APIKey:             channel.APIKey,
			SecretKey:          channel.SecretKey,
			Headers:            headers,
			tencentVODAppID:    tencentVODAppID,
			Model:              providerModelKey,
			ChannelModelKey:    modelKey,
			CapabilityConfig:   profile,
			Count:              "1",
			VideoGenerateAudio: "false",
			VideoWatermark:     "false",
			AudioVoice:         "alloy",
			AudioFormat:        "mp3",
			AudioSpeed:         "1",
		},
		Metadata: map[string]interface{}{},
	}
	var videoSeconds int
	switch capability {
	case "image":
		imageProfile := profile.Image
		input.ImageCapability = imageProfile
		input.Config.Size, input.Config.Quality = imageTestDefaults(imageProfile)
		if imageProfile.Parameters != nil {
			input.Config.ImageParameters = imageParameterDefaults(imageProfile.Parameters)
		}
		if imageProfile.Resolution.Supported {
			input.Config.ImageResolution = imageProfile.Resolution.Default
		}
		if err := applyImageParameterValues(&input.Config, imageProfile); err != nil {
			return nil, err
		}
	case "video":
		input.VideoCapability = profile.Video
		input.Config.Size, input.Config.VQuality = profile.Video.DefaultRatio, profile.Video.DefaultResolution
		videoSeconds = profile.Video.Duration.Default
		input.Config.VideoSeconds = strconv.Itoa(videoSeconds)
		if adapter, ok := release.Registry.Resolve(string(protocol)); string(protocol) == "tack2ai-video" && ok && tack2aiCatalogVideoOutputs(adapter.Metadata()) {
			input.Config.VideoGenerateAudio = strconv.FormatBool(profile.Video.GenerateAudio.Supported && profile.Video.GenerateAudio.Default)
			input.Config.VideoWatermark = strconv.FormatBool(profile.Video.Watermark.Supported && profile.Video.Watermark.Default)
		}
	}
	if capability == "audio" && string(protocol) == tack2aiAudioProtocol {
		capabilityConfig := req.CapabilityConfig
		if capabilityConfig == nil || capabilityConfig.Audio == nil {
			// 导入的语音配置不会从测试表单回传。只读同渠道、同协议、
			// 同上游模型的配置；即使新条目尚未启用也可以测试。
			saved, lookupErr := s.repo.ChannelModelByKeyIncludingDisabled(channel.ID, modelKey)
			if lookupErr != nil && !errors.Is(lookupErr, gorm.ErrRecordNotFound) {
				return nil, lookupErr
			}
			if saved != nil && saved.Protocol == protocol && normalizeCapability(saved.Capability) == capability &&
				firstNonEmpty(channelProviderModelKey(saved.ProviderModelKey, protocol), saved.ModelKey) == providerModelKey {
				capabilityConfig, lookupErr = DecodeModelCapabilityConfig(saved.CapabilityConfigJSON)
				if lookupErr != nil {
					return nil, BadAuthRequest("当前语音模型能力配置无效")
				}
			}
		}
		profile, normalizeErr := NormalizeModelCapabilityConfigForModel(capability, string(protocol), providerModelKey, capabilityConfig, s.protocolRegistry())
		if normalizeErr != nil {
			return nil, normalizeErr
		}
		if profile != nil && profile.Audio != nil && profile.Audio.VoiceRequired && profile.Audio.VoiceDefault == "" {
			return nil, BadAuthRequest("测试前需要为当前语音模型配置默认音色")
		}
		input.Config.CapabilityConfig = profile
		input.Config.AudioVoice, input.Config.AudioFormat, input.Config.AudioSpeed = "", "", ""
	}

	// 测试复用真实生成协议、运行时并发和熔断策略，但不创建用户任务或计费订单。
	testCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	testCtx = context.WithValue(testCtx, adminModelTestChannelKey{}, channel.ID)
	testCtx = context.WithValue(testCtx, providerAnalyticsKey{}, providerAnalyticsContext{
		Service: s, Billing: s.taskBilling(), UserID: actor.ID, ChannelID: channel.ID, Capability: capability,
		Operation: "admin_model_test", Model: modelKey, VideoSeconds: videoSeconds, ProxyURL: channel.ProxyURL,
	})
	testCtx = withProtocolRegistry(testCtx, release.Registry)
	startedAt := time.Now()
	switch capability {
	case "text":
		_, err = runTextTask(testCtx, input)
	case "image":
		_, err = runImageTask(testCtx, input)
	case "video":
		_, err = runVideoTask(testCtx, input)
	case "audio":
		_, err = runAudioTask(testCtx, input)
	}
	if err != nil {
		status := http.StatusBadGateway
		if errors.Is(err, context.DeadlineExceeded) {
			status = http.StatusGatewayTimeout
		}
		return nil, WrapAppError(status, "模型测试失败："+providerUserFacingErrorMessage(err), err)
	}
	return &AdminChannelModelTestResult{DurationMs: time.Since(startedAt).Milliseconds()}, nil
}

func imageTestDefaults(profile *ImageCapabilityConfig) (string, string) {
	size := ""
	if profile.Size.Parameter != "none" {
		size = strings.TrimSpace(profile.Size.Default)
	}
	quality := ""
	if profile.Quality.Supported {
		quality = strings.TrimSpace(profile.Quality.Default)
	}
	return size, quality
}
