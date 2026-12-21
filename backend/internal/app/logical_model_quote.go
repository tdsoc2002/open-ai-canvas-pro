package app

import (
	"context"
	"strings"

	"yingce/backend/internal/imagebilling"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

// LogicalModelQuote 是创作端当前参数命中的实际供应线路报价。
// Token 视频在上游返回真实 usage 前只能预估，创建任务仍以账务预留逻辑为准。
type LogicalModelQuote struct {
	ImageUsage                    *ImageQuote            `json:"imageUsage,omitempty"`
	VideoInputImages              *VideoInputImagesQuote `json:"videoInputImages,omitempty"`
	MinimaxH3IRChargeMicrocredits *int64                 `json:"minimaxH3IRChargeMicrocredits,omitempty"`
	LogicalModelID                string                 `json:"logicalModelId"`
	BillingMode                   string                 `json:"billingMode"`
	Quantity                      int64                  `json:"quantity"`
	AmountMicrocredits            int64                  `json:"amountMicrocredits"`
	Estimated                     bool                   `json:"estimated"`
	VideoTokenEstimate            *VideoTokenEstimate    `json:"videoTokenEstimate,omitempty"`
	// VideoUnitPriceMicrocredits is the video price per billable second, before reservation margin.
	VideoUnitPriceMicrocredits *int64 `json:"videoUnitPriceMicrocredits,omitempty"`
	// ReferenceVideo 仅在视频请求挂了参考视频时返回。
	ReferenceVideo   *QuoteReferenceVideo   `json:"referenceVideo,omitempty"`
	VideoEnhancement *VideoEnhancementQuote `json:"videoEnhancement,omitempty"`
	ImageUpscale     *ImageUpscaleQuote     `json:"imageUpscale,omitempty"`
}

type VideoEnhancementQuote struct {
	SourceFPS        float64 `json:"sourceFps"`
	OutputFPS        float64 `json:"outputFps"`
	SourceDurationMs int64   `json:"sourceDurationMs"`
}

type VideoInputImagesQuote struct {
	Count    int64 `json:"count"`
	Billable int64 `json:"billable"`
}

type ImageQuote struct {
	InputImages     int64 `json:"inputImages"`
	MaxOutputImages int64 `json:"maxOutputImages"`
}

type ChannelModelQuoteRequest struct {
	ChannelID              string             `json:"channelId"`
	ModelKey               string             `json:"modelKey"`
	Intent                 ModelRequestIntent `json:"intent"`
	SourceImageResourceID  string             `json:"sourceImageResourceId,omitempty"`
	SourceVideoResourceID  string             `json:"sourceVideoResourceId,omitempty"`
	VideoDraftSourceTaskID string             `json:"videoDraftSourceTaskId,omitempty"`
	CanvasID               string             `json:"canvasId,omitempty"`
	OutputFPS              *int               `json:"outputFps,omitempty"`
}

// QuoteChannelModel uses the same admission/defaults/SKU selection as task
// creation, without reserving credits or submitting a provider request.
func (s *Service) QuoteChannelModel(userID string, req ChannelModelQuoteRequest) (*LogicalModelQuote, error) {
	return s.QuoteChannelModelContext(context.Background(), userID, req)
}

func (s *Service) QuoteChannelModelContext(ctx context.Context, userID string, req ChannelModelQuoteRequest) (*LogicalModelQuote, error) {
	return s.QuoteWorkspaceChannelModel(ctx, userID, "", req)
}

func (s *Service) QuoteWorkspaceChannelModel(ctx context.Context, userID, teamID string, req ChannelModelQuoteRequest) (*LogicalModelQuote, error) {
	ownerID, err := s.WorkspaceContentKey(userID, teamID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.ChannelID) == "" || strings.TrimSpace(req.ModelKey) == "" {
		return nil, InvalidModelSelection("报价必须指定系统渠道和模型")
	}
	if err := validateQuoteIntent(req.Intent); err != nil {
		return nil, err
	}
	access, err := s.userGroupAccess(userID)
	if err != nil {
		return nil, err
	}
	var input map[string]any
	var draftBinding *taskProtocolBinding
	if req.VideoDraftSourceTaskID != "" {
		resolution, _ := req.Intent.Options["vquality"].(string)
		sourceID := strings.TrimSpace(req.VideoDraftSourceTaskID)
		if req.Intent.Capability != "video" || sourceID == "" || strings.TrimSpace(resolution) == "" || req.SourceVideoResourceID != "" || req.SourceImageResourceID != "" || req.OutputFPS != nil {
			return nil, BadAuthRequest("成片报价需要样片任务和目标分辨率")
		}
		// 成片只允许更换分辨率，报价和提交均从同一份已完成样片恢复计价依据。
		input = map[string]any{
			"mode":     "video",
			"config":   map[string]any{"channelId": req.ChannelID, "model": req.ModelKey, "vquality": resolution},
			"metadata": map[string]any{"videoDraftSourceTaskId": sourceID},
		}
		task := CreateTaskRequest{Type: "canvas_video", ProjectID: strings.TrimSpace(req.CanvasID)}
		draftBinding, err = s.prepareVideoDraftTask(ownerID, &task, input)
		if err != nil {
			return nil, err
		}
		req.Intent.Operation = task.Operation
	} else {
		input = quoteInput(req.Intent, req.ModelKey)
		input["config"].(map[string]any)["channelId"] = req.ChannelID
	}
	var processing *videoProcessingAdmission
	topaz := false
	enhance := req.Intent.Operation == VideoProcessingOperationEnhance
	if req.Intent.Capability == "video" && (enhance || req.Intent.Operation == VideoProcessingOperationEraseSubtitles) {
		if err := access.requireChannel(req.ChannelID); err != nil {
			return nil, err
		}
		item, err := s.repo.ChannelModelByKey(req.ChannelID, req.ModelKey)
		if err != nil {
			return nil, InvalidModelSelection("当前模型暂时不可用，请重新选择")
		}
		topaz = string(item.Protocol) == tack2aiTopazProtocol
		fixedTencentMPSOutput := false
		if string(item.Protocol) == tencentMPSEnhanceProtocol {
			profile, err := DecodeModelCapabilityConfig(item.CapabilityConfigJSON)
			if err != nil {
				return nil, BadAuthRequest("视频处理模型尚未配置处理参数，请联系管理员")
			}
			fixedTencentMPSOutput = !usesTencentMPSResolutionTiers(string(item.Protocol), profile)
		}
		if (enhance && !fixedTencentMPSOutput) || item.Protocol == tencentMPSEraseProtocol {
			if req.Intent.Inputs["video"] != 1 || strings.TrimSpace(req.SourceVideoResourceID) == "" {
				return nil, BadAuthRequest("请选择已保存的源视频后再报价")
			}
			input["referenceVideos"] = []any{map[string]any{"storageKey": "resource:" + strings.TrimSpace(req.SourceVideoResourceID)}}
			if req.OutputFPS != nil {
				input["metadata"] = map[string]any{"providerOptions": map[string]any{string(item.Protocol): map[string]any{"fps": *req.OutputFPS}}}
			}
			processing, err = s.prepareVideoProcessingInput(ctx, ownerID, input)
			if err != nil {
				return nil, err
			}
			if processing == nil || (enhance && !topaz && processing.OutputFPS <= 0) {
				return nil, BadAuthRequest("当前模型尚未配置视频处理参数")
			}
		}
	}
	input, selected, err := s.resolveSystemChannelModelSelectionWithModel(access, input, "canvas_"+req.Intent.Capability, req.Intent.Operation)
	if err != nil {
		return nil, err
	}
	if draftBinding != nil {
		if err := s.ValidateTaskCapability(input); err != nil {
			return nil, err
		}
		current, err := s.captureTaskProtocolBinding(input, selected)
		if err != nil {
			return nil, err
		}
		if err := requireSameVideoDraftBinding(*draftBinding, current); err != nil {
			return nil, err
		}
	}
	config := input["config"].(map[string]any)
	estimate := estimateTaskBillingTokens(input, req.Intent.Capability)
	intent := ModelRequestIntentFromTaskInput(input, "canvas_"+req.Intent.Capability, req.Intent.Operation)
	protocolID := stringValue(config["interfaceType"])
	sourceID := strings.TrimSpace(req.SourceImageResourceID)
	if _, mediaKit := mediaKitImageUpscaleLimits(protocolID); (mediaKit || protocolID == jiMengImageUpscaleProtocol) && (intent.Inputs["image"] != 1 || sourceID == "") {
		return nil, BadAuthRequest("请选择一张已保存的源图片后再报价")
	}
	if sourceID != "" && intent.Operation == imageUpscaleOperation && imageUpscaleNeedsSourceDimensions(protocolID) {
		resource, err := s.imageUpscaleSource(ownerID, sourceID)
		if err != nil {
			return nil, err
		}
		if teamID != "" && resource.UserID != ownerID {
			return nil, BadAuthRequest("源图片不属于当前团队")
		}
		intent.imageUpscale, err = s.estimateImageUpscale(ownerID, resource, protocolID, intent.Options["multiple"])
		if err != nil {
			return nil, err
		}
	}
	order, err := s.newBillingOrderWithPriceTier(userID, "", "quote", req.ChannelID, req.ModelKey, req.Intent.Capability, "model_quote", requestedBillingQuantity(req.Intent.Capability, config), estimate, stringValue(config["priceTierId"]), intent)
	if err != nil {
		return nil, err
	}
	quote, err := quoteFromOrder("", order, estimate)
	if err != nil {
		return nil, err
	}
	if processing != nil {
		quote.Estimated = enhance && !topaz
		if enhance {
			quote.VideoEnhancement = &VideoEnhancementQuote{SourceFPS: processing.SourceFPS, OutputFPS: processing.OutputFPS, SourceDurationMs: processing.DurationMs}
		}
		quote.ReferenceVideo = nil
	}
	if intent.imageUpscale != nil {
		intent.imageUpscale.ReservedAmountMicrocredits = order.ReservedAmountMicrocredits
		quote.ImageUpscale = intent.imageUpscale
	}
	return quote, nil
}

func validateQuoteIntent(intent ModelRequestIntent) error {
	if intent.Capability != "text" && intent.Capability != "image" && intent.Capability != "video" && intent.Capability != "audio" {
		return BadAuthRequest("报价请求缺少有效的模型能力类型")
	}
	for _, count := range intent.Inputs {
		if count < 0 || count > 128 {
			return BadAuthRequest("报价参考素材数量必须为 0 到 128 的整数")
		}
	}
	if durations := intent.ReferenceVideoDurationsMs; len(durations) > 0 {
		if len(durations) != intent.Inputs["video"] {
			return BadAuthRequest("参考视频时长数量必须与参考视频数量一致")
		}
		for _, duration := range durations {
			if duration <= 0 || duration > maxQuoteReferenceVideoMillis {
				return BadAuthRequest("参考视频时长必须为 1 毫秒到 1 小时之间的整数")
			}
		}
	}
	return nil
}

// maxQuoteReferenceVideoMillis 限制报价声明的单个参考视频时长，避免溢出；真实任务另行实测。
const maxQuoteReferenceVideoMillis int64 = 3_600_000

// QuoteReferenceVideo 是挂参考视频时的报价构成，供创作端写出“生成 5 秒 + 参考视频 8 秒”。
type QuoteReferenceVideo struct {
	Count int `json:"count"`
	// Billed 为 true 表示参考视频按带参考视频价格计入本次费用。
	Billed           bool    `json:"billed"`
	GeneratedSeconds int64   `json:"generatedSeconds"`
	ReferenceSeconds float64 `json:"referenceSeconds"`
	// BilledSeconds 是按秒计费时计入数量的参考视频秒数（向上取整）；Token 计费为 0。
	BilledSeconds int64 `json:"billedSeconds"`
	// Estimated 表示参考视频时长未知，按 15 秒上限预估；提交后以后端实测或公式快照为准。
	Estimated bool `json:"estimated"`
}

func quoteReferenceVideo(order *model.BillingOrder, estimate tokenBillingEstimate) *QuoteReferenceVideo {
	references := estimate.ReferenceVideos
	// 按次计费与时长无关，没有“生成 N 秒 + 参考视频 M 秒”的构成可写。
	if order.Capability != "video" || references.Count == 0 {
		return nil
	}
	detail := &QuoteReferenceVideo{Count: references.Count, Billed: order.ReferenceVideoBilled, ReferenceSeconds: float64(order.ReferenceVideoMillis) / 1000}
	switch order.BillingMode {
	case model.BillingModeMinimaxH3:
		detail.GeneratedSeconds = order.Quantity
		detail.Estimated = references.Measure == nil && !references.RecordedKnown
	case "per_second":
		if order.ReferenceVideoBilled {
			detail.BilledSeconds = (order.ReferenceVideoMillis + 999) / 1000
			detail.Estimated = references.Measure == nil && !references.RecordedKnown
		}
		detail.GeneratedSeconds = order.Quantity - detail.BilledSeconds
		if order.ReferenceVideoBilled && isTencentVODKling4ReferenceModel(order.Model) {
			detail.GeneratedSeconds = min(detail.GeneratedSeconds, order.Quantity/2)
			detail.BilledSeconds = order.Quantity - detail.GeneratedSeconds
		}
	case "token":
		if estimate.Video != nil {
			detail.GeneratedSeconds = estimate.Video.OutputSeconds
			if order.ReferenceVideoBilled {
				detail.ReferenceSeconds = estimate.Video.ReferenceSeconds
				detail.Estimated = estimate.Video.ReferenceDurationEstimated
			}
		}
	default:
		return nil
	}
	return detail
}

func quoteFromOrder(logicalModelID string, order *model.BillingOrder, estimate tokenBillingEstimate) (*LogicalModelQuote, error) {
	quote := &LogicalModelQuote{LogicalModelID: logicalModelID, BillingMode: order.BillingMode, Quantity: order.Quantity, AmountMicrocredits: order.AmountMicrocredits, Estimated: order.BillingMode == "token" || estimate.AutomaticVideoDuration}
	quote.MinimaxH3IRChargeMicrocredits = order.MinimaxH3IRChargeMicrocredits
	if order.BillingMode == model.BillingModeMinimaxH3 {
		quote.VideoInputImages = &VideoInputImagesQuote{Count: order.ImageInputImages, Billable: order.VideoBillableImages}
	}
	if order.BillingMode == "image_usage" {
		quote.Estimated = true
		quote.ImageUsage = &ImageQuote{InputImages: order.ImageInputImages, MaxOutputImages: order.ImageMaxOutputImages}
	}
	if order.BillingMode == "token" && order.Capability == "video" {
		quote.VideoTokenEstimate = estimate.Video
		if !order.ReferenceVideoBilled {
			// 与账单一致：参考视频不计费的模型只按生成时长估算。
			quote.VideoTokenEstimate = videoTokenEstimateWithoutReferences(estimate.Video)
		}
	}
	quote.ReferenceVideo = quoteReferenceVideo(order, estimate)
	if quote.ReferenceVideo != nil && quote.ReferenceVideo.Estimated {
		quote.Estimated = true
	}
	if order.Capability == "video" {
		outputPrice := order.OutputTokenPriceMicrocredits
		if quote.VideoTokenEstimate != nil {
			prices, _, err := order.TokenPrices(estimate.InputTokens)
			if err != nil {
				return nil, err
			}
			outputPrice = prices.Output
		}
		if err := quote.setVideoUnitPrice(order.UnitPriceMicrocredits, outputPrice, order.MultiplierBasisPoints); err != nil {
			return nil, err
		}
	}
	return quote, nil
}

func (q *LogicalModelQuote) setVideoUnitPrice(secondPrice, outputTokenPrice, multiplierBPS int64) error {
	var amount int64
	var err error
	switch q.BillingMode {
	case "per_second", model.BillingModeMinimaxH3:
		amount, err = creditAmount(secondPrice, 1, multiplierBPS)
	case "token":
		video := q.VideoTokenEstimate
		// Apply the video Token formula to one billable second, without the reservation margin.
		tokens := (video.OutputWidth*video.OutputHeight*video.FramesPerSecond + 1023) / 1024
		amount, err = kernel.TokenBillingAmount(multiplierBPS, kernel.TokenBillingTerm{Tokens: tokens, PriceMicrocredits: outputTokenPrice})
	default:
		return nil
	}
	if err != nil {
		return err
	}
	q.VideoUnitPriceMicrocredits = &amount
	return nil
}

func (s *Service) QuoteLogicalModel(userID string, logicalModelID string, intent ModelRequestIntent) (*LogicalModelQuote, error) {
	if err := validateQuoteIntent(intent); err != nil {
		return nil, err
	}
	access, err := s.userGroupAccess(userID)
	if err != nil {
		return nil, err
	}
	routed, err := s.ResolveLogicalModel(access, logicalModelID, intent)
	if err != nil {
		return nil, err
	}
	capability := normalizeCapability(intent.Capability)
	if capability == "" {
		return nil, BadAuthRequest("报价请求缺少模型能力类型")
	}
	if routed.ChannelModel.Protocol == model.ChannelInterfaceTencentVODVS && isTencentVODEditOperation(intent.Operation) {
		input := quoteInput(intent, routed.ChannelModel.ModelKey)
		options := input["config"].(map[string]any)
		if err := s.applyTencentVODEditBillingSettings(options, input, ""); err != nil {
			return nil, err
		}
		intent.Options = mergeIntentDefaults(intent.Options, nil)
		intent.Options["size"], intent.Options["videoSeconds"] = options["size"], options["videoSeconds"]
		routed, err = s.resolveLogicalModel(access, logicalModelID, intent, routed.Route.ID)
		if err != nil {
			return nil, err
		}
	}
	resolvedIntent := intent
	resolvedIntent.Options = mergeIntentDefaults(intent.Options, routed.Defaults)
	input := quoteInput(resolvedIntent, routed.ChannelModel.ModelKey)
	providerModelKey := routed.ChannelModel.ProviderModelKey
	if routed.PriceTier != nil {
		providerModelKey = firstNonEmpty(routed.PriceTier.ProviderModelKey, providerModelKey)
	}
	input["config"].(map[string]any)["providerModelKey"] = providerModelKey
	config, _ := input["config"].(map[string]any)
	quantity := requestedBillingQuantity(capability, config)
	if capability != "video" && capability != "audio" {
		quantity = 1
	}
	tokenEstimate := estimateTaskBillingTokens(input, capability)

	if routed.LogicalModel.PricePolicy == "channel" {
		priceTierID := ""
		if routed.PriceTier != nil {
			priceTierID = routed.PriceTier.ID
		}
		order, billingErr := s.newBillingOrderWithPriceTier(userID, "", "quote", routed.ChannelModel.ChannelID, routed.ChannelModel.ModelKey, capability, "model_quote", quantity, tokenEstimate, priceTierID, resolvedIntent)
		if billingErr != nil {
			return nil, billingErr
		}
		return quoteFromOrder(routed.LogicalModel.ID, order, tokenEstimate)
	}

	if routed.LogicalModel.PricePolicy != "unified" {
		return nil, BadAuthRequest("当前模型价格策略无效")
	}
	item, pricing, err := access.logicalGroupPrice(routed.LogicalModel)
	if err != nil {
		return nil, err
	}
	groupBPS := pricing.MultiplierBPS
	amount := int64(0)
	switch item.BillingMode {
	case imagebilling.Mode:
		imageInputs, imageOutputs, imageErr := imageBillingReservation(resolvedIntent)
		if imageErr != nil {
			return nil, imageErr
		}
		amount, err = imagebilling.Reserve(item.ImagePricing, imageInputs, imageOutputs, groupBPS)
		quantity = imageOutputs
	case "fixed_request":
		quantity = 1
		amount, err = kernel.UnitBillingAmountRounded(item.UnitPriceMicrocredits, 1, groupBPS)
	case "per_second":
		if (capability != "video" && capability != "audio") || quantity <= 0 {
			return nil, BadAuthRequest("当前模型按时长计费，但请求未提供有效时长")
		}
		amount, err = kernel.UnitBillingAmountRounded(item.UnitPriceMicrocredits, quantity, groupBPS)
	case "token":
		if routed.ChannelModel.Capability != capability || !supportsTokenBilling(capability, routed.ChannelModel.Protocol) {
			return nil, BadAuthRequest("当前供应线路不支持前台模型的 Token 计费方式")
		}
		if capability == "video" && (item.InputPriceMicrocredits != 0 || item.CachedPriceMicrocredits != 0 || item.CacheWritePriceMicrocredits != 0) {
			return nil, BadAuthRequest("视频 Token 仅按视频用量定价，请将输入与缓存价格设为 0")
		}
		tokenPricing := &model.ChannelModel{
			InputTokenPriceMicrocredits:      item.InputPriceMicrocredits,
			OutputTokenPriceMicrocredits:     item.OutputPriceMicrocredits,
			CachedTokenPriceMicrocredits:     item.CachedPriceMicrocredits,
			CacheWriteTokenPriceMicrocredits: item.CacheWritePriceMicrocredits,
		}
		amount, err = tokenEstimateAmountForOrder(tokenPricing, tokenEstimate, groupBPS, true)
		quantity = tokenEstimate.InputTokens + tokenEstimate.OutputTokens
	default:
		return nil, BadAuthRequest("当前模型计费方式暂不支持")
	}
	if err != nil {
		return nil, err
	}
	if amount < 0 {
		return nil, BadAuthRequest("当前模型尚未配置有效的用户价格")
	}
	quote := &LogicalModelQuote{
		LogicalModelID:     routed.LogicalModel.ID,
		BillingMode:        routed.LogicalModel.BillingMode,
		Quantity:           quantity,
		AmountMicrocredits: amount,
		Estimated:          routed.LogicalModel.BillingMode == "token",
	}
	if routed.LogicalModel.BillingMode == imagebilling.Mode {
		imageInputs, imageOutputs, imageErr := imageBillingReservation(resolvedIntent)
		if imageErr != nil {
			return nil, imageErr
		}
		quote.Estimated = true
		quote.ImageUsage = &ImageQuote{InputImages: imageInputs, MaxOutputImages: imageOutputs}
	}
	if quote.Estimated && capability == "video" {
		quote.VideoTokenEstimate = tokenEstimate.Video
	}
	if capability == "video" {
		if err := quote.setVideoUnitPrice(item.UnitPriceMicrocredits, item.OutputPriceMicrocredits, groupBPS); err != nil {
			return nil, err
		}
	}
	return quote, nil
}

func quoteInput(intent ModelRequestIntent, modelKey string) map[string]any {
	config := make(map[string]any, len(intent.Options)+1)
	for key, value := range intent.Options {
		config[key] = value
	}
	config["model"] = modelKey
	input := map[string]any{"mode": intent.Capability, "config": config}
	for kind, key := range map[string]string{"image": "referenceImages", "video": "referenceVideos", "audio": "referenceAudios"} {
		if count := intent.Inputs[kind]; count > 0 {
			references := make([]any, count)
			if kind == "video" && len(intent.ReferenceVideoDurationsMs) == count {
				for index, duration := range intent.ReferenceVideoDurationsMs {
					references[index] = map[string]any{"durationMs": duration}
				}
			}
			input[key] = references
		}
	}
	return input
}

func inputConfigValue(input map[string]any, key string) any {
	config, _ := input["config"].(map[string]any)
	if config == nil {
		return nil
	}
	return config[key]
}
