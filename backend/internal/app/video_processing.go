package app

// 视频处理任务（manifest provider kind=processing，例如火山 MediaKit 画质增强）的服务端规则：
//   - 以源视频为主体，不要求 prompt；
//   - 源时长、帧率档和处理参数一律由服务端从资源记录与后台配置重算，不信任客户端；
//   - 画质增强按预计输出规格与源时长预扣，按实测输出规格和毫秒时长结算。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

// videoProcessingMetadataKey 由服务端在 admission 时写入任务 metadata，客户端传入的同名字段会被清除。
const videoProcessingMetadataKey = "videoProcessing"
const videoEnhanceMeteringKey = "videoEnhanceMetering"

const (
	tack2aiTopazProtocol = "tack2ai-video-upscale"
	tack2aiTopazModel    = "topaz-starlight2.6"
)

var videoProcessingFPSBands = []string{"le30", "le60", "le120"}

type videoProcessingAdmission struct {
	Prompt     string
	SourceFPS  float64
	OutputFPS  float64
	DurationMs int64
}

// prepareVideoProcessingTask 识别系统渠道的视频处理模型并重写任务输入。
// 非处理模型返回 (nil, nil)，任务按普通生成链路继续。
func (s *Service) prepareVideoProcessingTask(userID string, input map[string]any) (*videoProcessingAdmission, error) {
	return s.prepareVideoProcessingInput(context.Background(), userID, input)
}

func (s *Service) prepareVideoProcessingInput(ctx context.Context, userID string, input map[string]any) (*videoProcessingAdmission, error) {
	metadata, _ := input["metadata"].(map[string]any)
	if metadata != nil {
		delete(metadata, videoProcessingMetadataKey)
		delete(metadata, videoEnhanceMeteringKey)
	}
	config, _ := input["config"].(map[string]any)
	if stringValue(input["mode"]) != "video" || config == nil {
		return nil, nil
	}
	channelID := strings.TrimSpace(stringValue(config["channelId"]))
	modelKey := strings.TrimPrefix(strings.TrimSpace(stringValue(config["model"])), "models/")
	if channelID == "" || modelKey == "" {
		return nil, nil
	}
	channelModel, err := s.repo.ChannelModelByKey(channelID, modelKey)
	if err != nil {
		// 模型不存在等错误由后续系统渠道 admission 统一报告。
		return nil, nil
	}
	protocolID := string(channelModel.Protocol)
	metadataInfo, ok := s.protocolMetadata(protocolID)
	if !ok || !metadataInfo.Kind.IsProcessing() {
		return nil, nil
	}
	capabilityConfig, err := normalizedChannelModelCapability(channelModel, s.protocolRegistry())
	if err != nil || capabilityConfig == nil || capabilityConfig.Video == nil || capabilityConfig.Video.Processing == nil {
		return nil, BadAuthRequest("视频处理模型尚未配置处理参数，请联系管理员")
	}
	profile := capabilityConfig.Video
	processing := profile.Processing

	videos, _ := input["referenceVideos"].([]any)
	if len(videos) != 1 {
		return nil, BadAuthRequest("视频处理需要且只能提交一个源视频")
	}
	if images, _ := input["referenceImages"].([]any); len(images) > 0 {
		return nil, BadAuthRequest("视频处理不接受参考图片")
	}
	if audios, _ := input["referenceAudios"].([]any); len(audios) > 0 {
		return nil, BadAuthRequest("视频处理不接受参考音频")
	}
	source, _ := videos[0].(map[string]any)
	if source == nil {
		return nil, BadAuthRequest("源视频引用格式无效")
	}
	storageKey := strings.TrimSpace(stringValue(source["storageKey"]))
	if !strings.HasPrefix(storageKey, "resource:") {
		return nil, BadAuthRequest("源视频需先保存到资源库后再处理")
	}
	resource, err := assets.ReferenceResource(s.repo, userID, strings.TrimPrefix(storageKey, "resource:"))
	if err != nil {
		return nil, BadAuthRequest("源视频资源不存在或无权访问")
	}
	if resource.Status != model.ResourceStatusReady {
		return nil, BadAuthRequest("源视频尚未上传完成")
	}
	mime := strings.ToLower(strings.TrimSpace(resource.MimeType))
	if mime != "" && !strings.HasPrefix(mime, "video/") {
		return nil, BadAuthRequest("源资源不是视频")
	}
	topaz := protocolID == tack2aiTopazProtocol
	mpsErase := protocolID == tencentMPSEraseProtocol
	if topaz && mime != "" && mime != "video/mp4" && mime != "video/quicktime" {
		return nil, BadAuthRequest("Topaz 仅支持 MP4 或 MOV 源视频")
	}
	// 单模板 MPS 沿用固定输出计费，多规格模型由价格档选择模板。
	mpsResolutionTiers := usesTencentMPSResolutionTiers(protocolID, capabilityConfig)
	fixedOutput := topaz || profile.DefaultOperation == VideoProcessingOperationDepth || profile.DefaultOperation == VideoProcessingOperationEraseSubtitles || (protocolID == tencentMPSEnhanceProtocol && !mpsResolutionTiers)
	maxSeconds := videoProcessingMaxSourceSeconds(profile)
	durationMs := resource.DurationMs
	if durationMs > int64(maxSeconds)*1000 {
		return nil, BadAuthRequest(fmt.Sprintf("源视频时长超过 %d 秒上限，请先截取片段后再处理", maxSeconds))
	}
	width, height := resource.Width, resource.Height
	sourceFPS := float64(0)
	if topaz || mpsErase || !fixedOutput {
		info, err := s.probeStoredVideoSpec(ctx, resource)
		if fixedOutput {
			if err != nil || info.DurationMs <= 0 || info.Width <= 0 || info.Height <= 0 {
				return nil, BadAuthRequest("无法读取源视频尺寸或时长，请重新上传后再试")
			}
			if mpsErase && min(info.Width, info.Height) > 2160 {
				return nil, BadAuthRequest("腾讯云 MPS 去字幕仅支持短边不超过 2160 像素的源视频")
			}
		} else if err != nil || info.FPS <= 0 || info.DurationMs <= 0 {
			return nil, BadAuthRequest("无法读取源视频帧率或时长，请重新上传后再试")
		}
		sourceFPS, durationMs = info.FPS, info.DurationMs
		width, height = info.Width, info.Height
		if !fixedOutput && !mpsResolutionTiers {
			if err := validateVideoProcessingSourceSize(width, height, protocolID); err != nil {
				return nil, err
			}
		}
	}
	if durationMs <= 0 {
		return nil, BadAuthRequest("无法读取源视频时长，请重新上传后再试")
	}
	if durationMs > int64(maxSeconds)*1000 {
		return nil, BadAuthRequest(fmt.Sprintf("源视频时长超过 %d 秒上限，请先截取片段后再处理", maxSeconds))
	}
	seconds := int((durationMs + 999) / 1000)

	if metadata == nil {
		metadata = map[string]any{}
		input["metadata"] = metadata
	}
	allOptions, _ := metadata["providerOptions"].(map[string]any)
	if allOptions == nil {
		allOptions = map[string]any{}
	}
	options, _ := allOptions[protocolID].(map[string]any)
	if options == nil {
		options = map[string]any{}
	}
	band := ""
	outputFPS := float64(0)
	if topaz {
		topazOptions := make(map[string]any, 2)
		for _, field := range []string{"scale", "enhancement_strength"} {
			raw, exists := options[field]
			if !exists {
				continue
			}
			value, ok := numericScalar(raw)
			if !ok || math.IsNaN(value) || math.IsInf(value, 0) {
				return nil, BadAuthRequest("Topaz 的放大倍数和增强强度须为数字")
			}
			topazOptions[field] = value
		}
		options = topazOptions
		metadata[videoEnhanceMeteringKey] = true
	} else if fixedOutput {
		options = map[string]any{}
		region, hasRegion := metadata["subtitleEraseRegion"]
		if protocolID == VolcengineMediaKitEraseSubtitleRegionProtocol {
			box, err := parseVideoSubtitleEraseRegion(region)
			if err != nil {
				return nil, err
			}
			options["erase_ratio_location"] = []any{box}
		} else if hasRegion {
			return nil, BadAuthRequest("所选字幕擦除模型不支持框选区域")
		}
	} else {
		outputFPS, err = normalizeVideoProcessingOptions(processing, options, sourceFPS)
		if err != nil {
			return nil, err
		}
		band = videoFPSBand(outputFPS)
		if band == "" {
			return nil, BadAuthRequest("输出帧率超出 120 fps 计费范围，请选择受支持的输出帧率或更换源视频")
		}
		metadata[videoEnhanceMeteringKey] = true
	}
	// 只保留本 provider 命名空间，避免其它插件字段漂入上游请求。
	metadata["providerOptions"] = map[string]any{protocolID: options}
	metadata[videoProcessingMetadataKey] = true
	metadata["videoEditOperation"] = profile.DefaultOperation

	config["videoSeconds"] = strconv.Itoa(seconds)
	config["fpsBand"] = band
	if fixedOutput {
		delete(config, "vquality")
		delete(config, "fpsBand")
	}
	for _, key := range []string{"size", "videoGenerateAudio", "videoWatermark"} {
		delete(config, key)
	}
	if mpsErase {
		// 去字幕没有用户可选的输出参数。替换客户端选项，避免分辨率别名覆盖实测档位。
		for key := range config {
			if name := canonicalCapabilityOptionName(key); name == "vquality" || (name == "videoSeconds" && key != name) {
				delete(config, key)
			}
		}
		resolution := videoEnhancementOutputResolution(width, height)
		config["vquality"] = resolution
		input["capabilityOptions"] = map[string]any{"videoSeconds": seconds, "vquality": resolution}
		metadata[videoEnhanceMeteringKey] = true
	} else if capabilityOptions, ok := input["capabilityOptions"].(map[string]any); ok {
		for _, key := range []string{"size", "videoGenerateAudio", "videoWatermark"} {
			delete(capabilityOptions, key)
		}
		capabilityOptions["videoSeconds"] = seconds
		capabilityOptions["fpsBand"] = band
		if fixedOutput {
			delete(capabilityOptions, "vquality")
			delete(capabilityOptions, "fpsBand")
		}
	}
	source["durationMs"] = durationMs
	source["width"], source["height"] = width, height

	prompt := strings.TrimSpace(metadataInfo.Name)
	if prompt == "" {
		prompt = "视频处理"
	}
	if resolution := strings.TrimSpace(stringValue(config["vquality"])); resolution != "" {
		prompt += "（" + resolution + "）"
	}
	return &videoProcessingAdmission{Prompt: prompt, SourceFPS: sourceFPS, OutputFPS: outputFPS, DurationMs: durationMs}, nil
}

func parseVideoSubtitleEraseRegion(value any) (map[string]float64, error) {
	box, _ := value.(map[string]any)
	left, leftOK := box["left"].(float64)
	top, topOK := box["top"].(float64)
	right, rightOK := box["right"].(float64)
	bottom, bottomOK := box["bottom"].(float64)
	if !leftOK || !topOK || !rightOK || !bottomOK || !(0 <= left && left < right && right <= 1 && 0 <= top && top < bottom && bottom <= 1) {
		return nil, BadAuthRequest("请选择视频画面内的有效字幕区域")
	}
	return map[string]float64{"top_left_x": left, "top_left_y": top, "bottom_right_x": right, "bottom_right_y": bottom}, nil
}

func validateVideoProcessingSourceSize(width, height int, protocolID string) error {
	if width <= 0 || height <= 0 {
		return nil
	}
	short, long := min(width, height), max(width, height)
	maxShort, maxLong := 1080, 1920
	switch protocolID {
	case volcengineMediaKitEnhanceFastProtocol, volcengineMediaKitEnhanceStandardProtocol, volcengineMediaKitEnhanceProfessionalProtocol:
		maxShort, maxLong = 1440, 2560
	}
	if short < 360 || short > maxShort || long > maxLong {
		return BadAuthRequest(fmt.Sprintf("当前模型不支持 %d × %d 像素的源视频，请调整尺寸或更换视频。短边需为 360–%d 像素，长边最多 %d 像素。", width, height, maxShort, maxLong))
	}
	return nil
}

// normalizeVideoProcessingOptions 按后台帧率策略收敛 fps，并返回用于报价的输出帧率。
func normalizeVideoProcessingOptions(processing *VideoProcessingConfig, options map[string]any, sourceFPS float64) (float64, error) {
	outputFPS := sourceFPS
	switch processing.FPSPolicy {
	case VideoProcessingFPSKeepSource:
		delete(options, "fps")
	case VideoProcessingFPSUserSelect:
		fps, ok := numericScalar(options["fps"])
		if !ok || fps != math.Trunc(fps) || !containsInt(processing.FPSOptions, int(fps)) {
			return 0, BadAuthRequest("请选择后台允许的输出帧率")
		}
		options["fps"] = int(fps)
		outputFPS = fps
	default:
		return 0, BadAuthRequest("视频处理帧率策略无效，请联系管理员")
	}
	if raw, exists := options["bitrate_level"]; exists && raw != nil && strings.TrimSpace(fmt.Sprint(raw)) != "" {
		level := strings.ToLower(strings.TrimSpace(fmt.Sprint(raw)))
		if level != "low" && level != "medium" && level != "high" {
			return 0, BadAuthRequest("码率档位仅支持 low、medium、high")
		}
		options["bitrate_level"] = level
	} else {
		delete(options, "bitrate_level")
	}
	if raw, exists := options["bitrate"]; exists && raw != nil && strings.TrimSpace(fmt.Sprint(raw)) != "" {
		bitrate, ok := numericScalar(raw)
		if !ok || bitrate != math.Trunc(bitrate) || bitrate < 10 || bitrate > 150000 {
			return 0, BadAuthRequest("精确码率需为 10-150000 之间的整数（kbps）")
		}
		options["bitrate"] = int(bitrate)
	} else {
		delete(options, "bitrate")
	}
	for key := range options {
		switch key {
		case "fps", "bitrate_level", "bitrate":
		default:
			delete(options, key)
		}
	}
	return outputFPS, nil
}

// taskIsVideoProcessing 从终态保留的任务参数判断是否按实测输出时长结算。
func (s *Service) taskIsVideoProcessing(task model.Task) bool {
	if capabilityFromTaskType(task.Type) != "video" || strings.TrimSpace(task.InputJSON) == "" {
		return false
	}
	var input struct {
		Metadata             map[string]any `json:"metadata"`
		GenerationParameters struct {
			VideoSeconds any `json:"videoSeconds"`
		} `json:"generationParameters"`
	}
	if json.Unmarshal([]byte(task.InputJSON), &input) != nil {
		return false
	}
	if flag, _ := input.Metadata[videoProcessingMetadataKey].(bool); flag {
		binding, err := decodeTaskProtocolBinding(task.ProtocolBindingJSON)
		// Topaz 和腾讯去字幕按提交时锁定的源片费用结算。
		return err != nil || (binding.ProviderID != tack2aiTopazProtocol && binding.ProviderID != tencentMPSEraseProtocol)
	}
	if input.GenerationParameters.VideoSeconds != "auto" {
		return false
	}
	binding, err := decodeTaskProtocolBinding(task.ProtocolBindingJSON)
	return err == nil && binding.ProviderID == string(model.ChannelInterfaceTencentVODVS) && isTencentVODHappyWan(binding.UpstreamModel)
}

// VideoProcessingOutputDurationMs 返回处理任务的实际输出时长：优先使用持久化资源的探测时长，
// 其次使用上游 usage.outputDurationSeconds。handled=false 表示不是处理任务；
// handled=true 且返回错误时，调用方必须进入待核对，不能按预扣金额结算。
func (s *Service) VideoProcessingOutputDurationMs(task model.Task) (int64, bool, error) {
	if !s.taskIsVideoProcessing(task) {
		return 0, false, nil
	}
	if resourceID, _ := taskOutputResource(task.ResultJSON, task.Type); resourceID != "" {
		if resource, err := s.repo.ResourceForUser(task.UserID, resourceID); err == nil && resource.DurationMs > 0 {
			return resource.DurationMs, true, nil
		}
	}
	var result struct {
		Usage map[string]any `json:"usage"`
	}
	if json.Unmarshal([]byte(task.ResultJSON), &result) == nil {
		if seconds, ok := numericScalar(result.Usage["outputDurationSeconds"]); ok && seconds > 0 {
			return int64(math.Ceil(seconds * 1000)), true, nil
		}
	}
	return 0, true, errors.New("视频处理结果缺少有效输出时长")
}

func (s *Service) videoEnhancementRateSnapshot(access *userGroupAccess, item *model.ChannelModel, order *model.BillingOrder) ([]model.VideoEnhancementRate, error) {
	policy, err := s.creditPolicy()
	if err != nil {
		return nil, err
	}
	var rates []model.VideoEnhancementRate
	for _, tier := range item.PriceTiers {
		if !tier.Enabled || !tier.PriceConfigured || tier.BillingMode != "per_second" {
			continue
		}
		selector := skuSelectorForTier(tier)
		if operation := selector["operation"]; operation != "" && operation != "*" && operation != VideoProcessingOperationEnhance {
			continue
		}
		fixed, err := access.fixedChannelTierPricing(item, &tier)
		if err != nil {
			return nil, err
		}
		var pricing groupPricing
		var prices tierCreditPrices
		if fixed == nil {
			pricing, prices, err = groupTierPricesWithPolicy(policy, access, item, &tier, item.ModelKey)
		} else {
			pricing = access.fixedGroupPricing()
			prices, err = creditTierPrices(pricing, fixed)
		}
		if err != nil {
			return nil, err
		}
		if tier.ID == order.PriceTierID {
			prices.Unit, pricing.MultiplierBPS = order.UnitPriceMicrocredits, order.MultiplierBasisPoints
			pricing.Currency, pricing.RateMicrocredits = order.PriceCurrency, order.CurrencyRateMicrocredits
		}
		rates = append(rates, model.VideoEnhancementRate{
			TierID: tier.ID, TierVersion: tier.PriceVersion, Selector: selector,
			UnitPriceMicrocredits: prices.Unit, MultiplierBasisPoints: pricing.MultiplierBPS,
			Currency: pricing.Currency, CurrencyRateMicrocredits: pricing.RateMicrocredits,
			CostConfigured: tier.CostPricing.Configured, CostPerSecond: tier.CostPricing.UnitPriceMicrocredits,
		})
	}
	if len(rates) == 0 {
		return nil, BadAuthRequest("画质增强未配置实际输出的计费档位")
	}
	return rates, nil
}

func videoEnhancementOutputResolution(width, height int) string {
	switch short := min(width, height); {
	case short <= 0 || short > 4320:
		return ""
	case short <= 720:
		return "720p"
	case short <= 1080:
		return "1080p"
	case short <= 1440:
		return "1440p"
	case short <= 2160:
		return "2160p"
	case short <= 3456:
		return "3456p"
	default:
		return "4320p"
	}
}

func (s *Service) videoEnhancementOutputSpec(task model.Task) (resolution string, fps float64, durationMs int64) {
	if resourceID, _ := taskOutputResource(task.ResultJSON, task.Type); resourceID != "" {
		if resource, err := s.repo.ResourceForUser(task.UserID, resourceID); err == nil {
			if output, err := s.probeStoredVideoSpec(context.Background(), resource); err == nil {
				resolution = videoEnhancementOutputResolution(output.Width, output.Height)
				fps, durationMs = output.FPS, output.DurationMs
				if output.Width > 0 && output.Height > 0 && resolution == "" {
					return "", fps, durationMs
				}
			}
		}
	}
	var result struct {
		Usage map[string]any `json:"usage"`
	}
	if json.Unmarshal([]byte(task.ResultJSON), &result) != nil {
		return resolution, fps, durationMs
	}
	if resolution == "" {
		reported := strings.ToLower(strings.TrimSpace(stringValue(result.Usage["outputResolution"])))
		if w, h, found := strings.Cut(reported, "x"); found {
			width, _ := strconv.Atoi(strings.TrimSpace(w))
			height, _ := strconv.Atoi(strings.TrimSpace(h))
			resolution = videoEnhancementOutputResolution(width, height)
		} else {
			shortEdge, _ := strconv.Atoi(strings.TrimSuffix(normalizeChannelModelTierResolution(reported), "p"))
			resolution = videoEnhancementOutputResolution(shortEdge, shortEdge)
		}
	}
	if fps == 0 {
		fps, _ = numericScalar(result.Usage["outputFps"])
	}
	if durationMs == 0 {
		if seconds, ok := numericScalar(result.Usage["outputDurationSeconds"]); ok && seconds > 0 && seconds <= float64(math.MaxInt64/1000) {
			durationMs = int64(math.Round(seconds * 1000))
		}
	}
	return resolution, fps, durationMs
}

func videoEnhancementActualRate(rates []model.VideoEnhancementRate, resolution string, fps float64, durationMs int64) *model.VideoEnhancementRate {
	band := videoFPSBand(fps)
	if resolution == "" || band == "" || durationMs <= 0 {
		return nil
	}
	selector := skuSelectorForIntent(ModelRequestIntent{
		Capability: "video", Operation: VideoProcessingOperationEnhance, Inputs: map[string]int{"video": 1},
		Options: map[string]any{"vquality": resolution, "fpsBand": band, "videoSeconds": (durationMs-1)/1000 + 1},
	})
	var chosen *model.VideoEnhancementRate
	bestScore := -1
	for i := range rates {
		if matched, score := matchSKUSelector(rates[i].Selector, selector); matched && score > bestScore {
			chosen, bestScore = &rates[i], score
		}
	}
	return chosen
}

// settleVideoProcessingBilling 使用下单时的价格档和处理后的实测规格结算。
func (s *Service) settleVideoProcessingBilling(task model.Task, providerRequestID string) (bool, error) {
	if task.BillingOrderID == "" {
		return false, nil
	}
	billing := s.taskBilling()
	order, err := billing.BillingOrder(task.BillingOrderID)
	if err != nil || order == nil || order.Capability != "video" || order.BillingMode != "per_second" {
		return false, err
	}
	if binding, err := decodeTaskProtocolBinding(task.ProtocolBindingJSON); err == nil && len(binding.VideoEnhancementRates) > 0 {
		resolution, fps, durationMs := s.videoEnhancementOutputSpec(task)
		rate := videoEnhancementActualRate(binding.VideoEnhancementRates, resolution, fps, durationMs)
		if rate == nil {
			return true, errors.New("画质增强缺少有效输出规格、时长或对应计费档，需人工核对")
		}
		return true, s.repo.SettleVideoEnhancementOrder(order.ID, providerRequestID, durationMs, *rate)
	}
	durationMs, handled, err := s.VideoProcessingOutputDurationMs(task)
	if !handled {
		return false, nil
	}
	if err != nil {
		return true, err
	}
	return true, billing.SettleBillingWithAudioDuration(task.BillingOrderID, providerRequestID, durationMs)
}
