package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"yingce/backend/internal/model"
	protocolcontract "yingce/backend/internal/protocol"
)

// ModelCapabilityConfig 是模型能力声明，不包含供应商字段名；协议适配器负责把统一参数映射到上游请求。
type ModelCapabilityConfig struct {
	MediaTransport *ReferenceMediaTransport `json:"mediaTransport,omitempty"`
	Version        int                      `json:"version"`
	Text           *TextCapabilityConfig    `json:"text,omitempty"`
	Image          *ImageCapabilityConfig   `json:"image,omitempty"`
	Video          *VideoCapabilityConfig   `json:"video,omitempty"`
	Audio          *AudioCapabilityConfig   `json:"audio,omitempty"`
}

// AudioCapabilityConfig is the declared contract for the Tack2AI speech endpoint.
// Older routes without a catalog profile keep their existing behavior.
type AudioCapabilityConfig struct {
	VoiceDefault          string   `json:"voiceDefault,omitempty"`
	Voices                []string `json:"voices,omitempty"`
	VoiceRequired         bool     `json:"voiceRequired,omitempty"`
	Formats               []string `json:"formats,omitempty"`
	FormatDefault         string   `json:"formatDefault,omitempty"`
	InstructionsSupported bool     `json:"instructionsSupported,omitempty"`
	MaxInputChars         int      `json:"maxInputChars,omitempty"`
	MaxImages             int      `json:"maxImages,omitempty"`
	MaxAudios             int      `json:"maxAudios,omitempty"`
	MaxReferences         int      `json:"maxReferences,omitempty"`
	ReferenceEncoding     string   `json:"referenceEncoding,omitempty"`
	SpeedSupported        bool     `json:"speedSupported,omitempty"`
	SpeedMin              *float64 `json:"speedMin,omitempty"`
	SpeedMax              *float64 `json:"speedMax,omitempty"`
}

type TextCapabilityConfig struct {
	// Streaming controls whether this model accepts upstream SSE text responses.
	// A nil value is treated as true for backwards compatibility with older configs.
	Streaming *bool `json:"streaming,omitempty"`
	// ContextWindowTokens is the provider's total input plus output context window.
	// It is a model contract, not an application transport ceiling.
	ContextWindowTokens int `json:"contextWindowTokens"`
	// MaxOutputTokens is the provider's maximum completion/reasoning budget.
	MaxOutputTokens int                 `json:"maxOutputTokens"`
	References      TextReferenceConfig `json:"references"`
	// Thinking 声明模型支持的思考档位和上游写法；为空时按协议沿用开关语义，见 text_thinking.go。
	Thinking *TextThinkingConfig `json:"thinking,omitempty"`
}

type TextReferenceConfig struct {
	PromptMaxChars int   `json:"promptMaxChars"`
	MaxImages      int   `json:"maxImages"`
	MaxImageBytes  int64 `json:"maxImageBytes"`
	MaxVideos      int   `json:"maxVideos"`
	MaxVideoBytes  int64 `json:"maxVideoBytes"`
}

type ImageCapabilityConfig struct {
	Processing string                            `json:"processing,omitempty"`
	Parameters []protocolcontract.ImageParameter `json:"parameters"`
	References ImageReferenceConfig              `json:"references"`
	Size       ImageSizeConfig                   `json:"size"`
	Resolution ImageResolutionConfig             `json:"resolution"`
	Quality    ImageQualityConfig                `json:"quality"`
	// ResolutionUsesQuality is reserved for protocols whose documented quality
	// values are actually resolution tiers (for example Gemini imageSize).
	ResolutionUsesQuality bool               `json:"resolutionUsesQuality,omitempty"`
	TransparentBackground VideoBooleanConfig `json:"transparentBackground"`
	ResponseFormat        ParameterSupport   `json:"responseFormat"`
	OutputFormat          ParameterSupport   `json:"outputFormat"`
	MaxOutputs            int                `json:"maxOutputs"`
}

type ImageReferenceConfig struct {
	PromptMaxChars int   `json:"promptMaxChars"`
	MaxImages      int   `json:"maxImages"`
	MaxImageBytes  int64 `json:"maxImageBytes"`
	MaskSupported  bool  `json:"maskSupported"`
}

type ImageSizeConfig struct {
	Parameter   string            `json:"parameter"`
	Values      []string          `json:"values"`
	Default     string            `json:"default"`
	AllowCustom bool              `json:"allowCustom"`
	Presets     []ImageSizePreset `json:"presets,omitempty"`
	DefaultTier string            `json:"defaultTier,omitempty"`
}

type ImageSizePreset struct {
	Tier   string `json:"tier"`
	Ratio  string `json:"ratio"`
	Size   string `json:"size"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

type ImageQualityConfig struct {
	Supported bool     `json:"supported"`
	Values    []string `json:"values"`
	Default   string   `json:"default"`
}

type ImageResolutionConfig struct {
	Supported bool     `json:"supported"`
	Values    []string `json:"values"`
	Default   string   `json:"default"`
}

type ParameterSupport struct {
	Supported bool   `json:"supported"`
	Default   string `json:"default,omitempty"`
}

type VideoCapabilityConfig struct {
	providerID        string
	providerModel     string
	referenceContract *protocolcontract.VideoReferenceContract
	References        VideoReferenceConfig                       `json:"references"`
	Duration          VideoDurationConfig                        `json:"duration"`
	DurationSupported *bool                                      `json:"durationSupported,omitempty"`
	Ratios            []string                                   `json:"ratios"`
	DefaultRatio      string                                     `json:"defaultRatio"`
	Resolutions       []string                                   `json:"resolutions"`
	DefaultResolution string                                     `json:"defaultResolution"`
	FixedScreenSpec   *VideoScreenSpecConfig                     `json:"fixedScreenSpec,omitempty"`
	GenerateAudio     VideoBooleanConfig                         `json:"generateAudio"`
	Watermark         VideoBooleanConfig                         `json:"watermark"`
	Operations        []string                                   `json:"operations"`
	DefaultOperation  string                                     `json:"defaultOperation"`
	ModeLimits        map[string]protocolcontract.VideoModeLimit `json:"modeLimits,omitempty"`
	Tack2AI           *Tack2AIVideoCapability                    `json:"tack2ai,omitempty"`
	Draft             *protocolcontract.VideoDraftCapability     `json:"draft,omitempty"`
	// Processing 只用于 kind=processing 的视频处理 provider（如画质增强），
	// 生成类模型保持 nil。
	Processing *VideoProcessingConfig `json:"processing,omitempty"`
}

func (video *VideoCapabilityConfig) maxImagesFor(operation string) int {
	capacity := video.References.MaxImages
	if limit, ok := video.ModeLimits[operation]; ok {
		capacity = min(capacity, limit.MaxImages)
	}
	if limit, limited := video.referenceContract.ImageLimit(video.providerModel, operation); limited {
		return min(capacity, limit)
	}
	return capacity
}

const (
	VideoProcessingFPSKeepSource = "keep_source"
	VideoProcessingFPSUserSelect = "user_select"
	// 轮询上限固定 1 小时，按大模型画质增强 RTF≈20 估算，源视频默认不超过 180 秒。
	DefaultVideoProcessingMaxSourceSeconds = 180
	// VideoProcessingOperationEnhance 是画质增强任务的 operation，前后端与价格档共用。
	VideoProcessingOperationEnhance        = "enhance"
	VideoProcessingOperationDepth          = "depth"
	VideoProcessingOperationEraseSubtitles = "erase_subtitles"
	MediaKitDepthMaxSourceSeconds          = 600
	// VolcengineMediaKitEnhanceVideoProtocol 是官方插件 volcengine-mediakit 的画质增强 provider。
	VolcengineMediaKitEnhanceVideoProtocol        = "volcengine-mediakit-enhance-video"
	volcengineMediaKitEnhanceFastProtocol         = "volcengine-mediakit-enhance-video-fast"
	volcengineMediaKitEnhanceStandardProtocol     = "volcengine-mediakit-enhance-video-standard"
	volcengineMediaKitEnhanceProfessionalProtocol = "volcengine-mediakit-enhance-video-professional"
	VolcengineMediaKitVideoDepthProtocol          = "volcengine-mediakit-video-depth"
	VolcengineMediaKitEraseSubtitlesProtocol      = "volcengine-mediakit-erase-video-subtitle"
	VolcengineMediaKitEraseSubtitleRegionProtocol = "volcengine-mediakit-erase-video-subtitle-pro"
)

// VideoProcessingConfig 是视频处理工具的后台配置：帧率策略决定用户是否选择帧率，
// 价格档通过 vquality + fpsBand 选择，按预计规格与源时长预扣，按实际输出规格和时长结算。
type VideoProcessingConfig struct {
	FPSPolicy        string `json:"fpsPolicy"`
	FPSOptions       []int  `json:"fpsOptions,omitempty"`
	MaxSourceSeconds int    `json:"maxSourceSeconds,omitempty"`
}

type VideoScreenSpecConfig struct {
	Ratios            []string `json:"ratios"`
	DefaultRatio      string   `json:"defaultRatio"`
	Resolutions       []string `json:"resolutions"`
	DefaultResolution string   `json:"defaultResolution"`
}

type VideoReferenceConfig struct {
	MiddleFrames          bool                               `json:"middleFrames,omitempty"`
	AllowLastFrameOnly    bool                               `json:"allowLastFrameOnly,omitempty"`
	FramePolicy           *protocolcontract.VideoFramePolicy `json:"framePolicy,omitempty"`
	MaxTotalItems         *int                               `json:"maxTotalItems,omitempty"`
	PromptMaxChars        int                                `json:"promptMaxChars"`
	MinImages             int                                `json:"minImages"`
	MaxImages             int                                `json:"maxImages"`
	MaxImageBytes         int64                              `json:"maxImageBytes"`
	MaxVideos             int                                `json:"maxVideos"`
	MaxVideoBytes         int64                              `json:"maxVideoBytes"`
	MaxTotalVideoDuration *int                               `json:"maxTotalVideoDurationSeconds,omitempty"`
	MaxAudios             int                                `json:"maxAudios"`
	MaxAudioBytes         int64                              `json:"maxAudioBytes"`
	MaxTotalAudioDuration *int                               `json:"maxTotalAudioDurationSeconds,omitempty"`
}

// DefaultVideoPromptMaxChars 是普通视频模型提示词字符数的默认上限。
// 视频提示词由输入框文本、连线内容和技能上下文合成，远长于用户手输内容；
// 默认值过小会把画布工作流正常可用的提示词拦在本地。管理员仍可按模型覆盖。
const DefaultVideoPromptMaxChars = 8000

type VideoDurationConfig struct {
	Selection string `json:"selection"`
	Automatic bool   `json:"automatic,omitempty"`
	Min       int    `json:"min,omitempty"`
	Max       int    `json:"max,omitempty"`
	Step      int    `json:"step,omitempty"`
	Values    []int  `json:"values,omitempty"`
	Default   int    `json:"default"`
}

type VideoBooleanConfig struct {
	Supported bool `json:"supported"`
	Default   bool `json:"default"`
}

func DecodeModelCapabilityConfig(raw string) (*ModelCapabilityConfig, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var value ModelCapabilityConfig
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return nil, err
	}
	return &value, nil
}

// normalizedChannelModelCapability 按渠道模型绑定的插件版本读取能力配置。
func normalizedChannelModelCapability(channelModel *model.ChannelModel, registries ...*protocolcontract.Registry) (*ModelCapabilityConfig, error) {
	if channelModel == nil {
		return nil, errors.New("渠道模型为空")
	}
	var registry *protocolcontract.Registry
	if len(registries) > 0 && registries[0] != nil {
		release, err := selectModelRelease(registries[0], string(channelModel.Protocol), channelModel.ProtocolRelease, false)
		if err != nil {
			return nil, err
		}
		registry = release.Registry
	}
	return resolvedChannelModelCapability(channelModel, registry)
}

func resolvedChannelModelCapability(channelModel *model.ChannelModel, registry *protocolcontract.Registry) (*ModelCapabilityConfig, error) {
	capability := normalizeCapability(channelModel.Capability)
	if capability == "audio" && !isTack2AIAudioProtocol(string(channelModel.Protocol)) {
		return nil, nil
	}
	if capability != "text" && capability != "image" && capability != "video" && capability != "audio" {
		return nil, fmt.Errorf("不支持的渠道模型能力：%s", channelModel.Capability)
	}
	config, err := DecodeModelCapabilityConfig(channelModel.CapabilityConfigJSON)
	if err != nil {
		return nil, fmt.Errorf("解析渠道模型能力配置失败：%w", err)
	}
	return NormalizeModelCapabilityConfigForModel(capability, string(channelModel.Protocol), firstNonEmpty(channelModel.ProviderModelKey, channelModel.ModelKey), config, registry)
}

func NormalizeModelCapabilityConfig(capability string, protocol string, input *ModelCapabilityConfig) (*ModelCapabilityConfig, error) {
	return NormalizeModelCapabilityConfigForModel(capability, protocol, "", input)
}

func customMediaCapability(mode string, config providerConfig, registry *protocolcontract.Registry) (*ModelCapabilityConfig, error) {
	profile := config.CapabilityConfig
	switch mode {
	case "image":
		if profile == nil || profile.Image == nil {
			profile = &ModelCapabilityConfig{Image: DefaultImageCapabilityConfig(config.InterfaceType, config.Model)}
		}
	case "video":
		if profile == nil || profile.Video == nil {
			if config.InterfaceType != string(model.ChannelInterfaceAgnesVideo) {
				return nil, nil
			}
			profile = DefaultModelCapabilityConfigForModel(config.InterfaceType, config.Model)
		}
	}
	return NormalizeModelCapabilityConfigForModel(mode, config.InterfaceType, config.Model, profile, registry)
}

func NormalizeModelCapabilityConfigForModel(capability string, protocol string, modelName string, input *ModelCapabilityConfig, registries ...*protocolcontract.Registry) (*ModelCapabilityConfig, error) {
	if protocol == tack2aiAudioTaskProtocol && (input == nil || input.Audio == nil) {
		return nil, BadAuthRequest("请先配置异步音频模型能力")
	}
	if capability == "audio" && (!isTack2AIAudioProtocol(protocol) || input == nil || input.Audio == nil) {
		return nil, nil
	}
	if capability != "text" && capability != "image" && capability != "video" && capability != "audio" {
		return nil, BadAuthRequest("不支持的渠道模型能力：" + capability)
	}
	var registry *protocolcontract.Registry
	if len(registries) > 0 {
		registry = registries[0]
	}
	var transport *ReferenceMediaTransport
	if input != nil {
		var err error
		transport, err = normalizeReferenceMediaTransport(input.MediaTransport)
		if err != nil {
			return nil, err
		}
	}
	if capability == "audio" {
		audio := *input.Audio
		// TD 的裸 PCM 产物没有声道、采样率和位深，且可能被标成 MP3。画布只展示可独立解码的格式。
		if protocol == tack2aiAudioTaskProtocol {
			audio.Formats = slices.DeleteFunc(slices.Clone(audio.Formats), isRawPCM)
			if len(input.Audio.Formats) > 0 && len(audio.Formats) == 0 || isRawPCM(audio.FormatDefault) {
				return nil, BadAuthRequest("异步音频需要支持可独立解码的格式，不能只提供裸 PCM 或将其设为默认值")
			}
		}
		if err := validateTack2AIAudioCapability(&audio, protocol); err != nil {
			return nil, err
		}
		return &ModelCapabilityConfig{Version: 1, MediaTransport: transport, Audio: &audio}, nil
	}
	if capability == "text" {
		if input == nil || input.Text == nil {
			return nil, BadAuthRequest("请配置文本模型能力参数")
		}
		text := *input.Text
		if text.Streaming == nil {
			streaming := true
			text.Streaming = &streaming
		}
		if text.ContextWindowTokens == 0 {
			text.ContextWindowTokens = 128000
		}
		if text.MaxOutputTokens == 0 {
			text.MaxOutputTokens = 16384
		}
		value := &ModelCapabilityConfig{Version: 1, MediaTransport: transport, Text: &text}
		if err := validateTextCapabilityConfig(value.Text); err != nil {
			return nil, err
		}
		thinking, err := normalizeTextThinkingConfig(text.Thinking, thinkingWireForProtocol(protocol, registry), text.MaxOutputTokens)
		if err != nil {
			return nil, err
		}
		value.Text.Thinking = thinking
		return value, nil
	}
	if capability == "image" {
		if input == nil || input.Image == nil {
			return nil, BadAuthRequest("请配置图片模型能力参数")
		}
		image := *input.Image
		image.Processing = ""
		if isImageUpscaleProtocol(protocol) {
			image.Processing = imageUpscaleOperation
			image.References.MaxImages, image.References.MaskSupported = 1, false
			image.MaxOutputs = 1
			if protocol == tack2aiImageUpscaleProtocol {
				image.References.MaxImageBytes = tack2aiUpscaleMaxBytes
			}
			if protocol == jiMengImageUpscaleProtocol {
				image.References.MaxImageBytes = jiMengImageUpscaleMaxBytes
			}
			if _, mediaKit := mediaKitImageUpscaleLimits(protocol); mediaKit {
				image.References.MaxImageBytes = mediaKitImageUpscaleMaxBytes
			}
		}
		image.Size.Values = slices.Clip(image.Size.Values)
		if image.Parameters == nil {
			normalizeLegacyImageResolutionConfig(protocol, &image)
		}
		var adapter protocolcontract.Adapter
		if registry != nil {
			adapter, _ = registry.Resolve(protocol)
		}
		if adapter != nil {
			metadata := adapter.Metadata()
			if protocol == tencentVODImageProtocol && isTencentVODBanana3(modelName) {
				metadata.ImageParameters = append(slices.Clone(metadata.ImageParameters), tencentVODBanana3ImageParameters()...)
			}
			if err := resolveImageCapabilityParameters(&image, metadata.ImageParameters, modelName, metadata.Create); err != nil {
				return nil, err
			}
		} else if err := protocolcontract.ValidateImageParameters(image.Parameters); err != nil {
			return nil, BadAuthRequest(err.Error())
		}
		if imageUpscaleNeedsSourceDimensions(protocol) {
			name, label := "multiple", "放大倍数"
			if protocol == jiMengImageUpscaleProtocol {
				name, label = "targetResolution", "目标分辨率"
			}
			index := slices.IndexFunc(image.Parameters, func(field protocolcontract.ImageParameter) bool {
				return field.Name == name && field.IsEnabled() && len(field.Values) > 0
			})
			if index < 0 {
				return nil, BadAuthRequest("图片超分需至少启用一个" + label)
			}
			image.Parameters = []protocolcontract.ImageParameter{image.Parameters[index]}
		}
		if image.Parameters != nil {
			projectImageParameters(&image)
		} else {
			image.ResolutionUsesQuality = strings.TrimSpace(protocol) == string(model.ChannelInterfaceGeminiImage)
			fillMissingImageSizePresets(&image, protocol)
		}
		value := &ModelCapabilityConfig{Version: 1, MediaTransport: transport, Image: &image}
		if err := validateImageCapabilityConfig(value.Image); err != nil {
			return nil, err
		}
		return value, nil
	}
	if input == nil || input.Video == nil {
		return nil, BadAuthRequest("请配置视频模型能力参数")
	}
	// 已保存和提交的能力由管理员决定；型号建议只用于构造默认配置。
	video := input.Video
	if isTencentMPSVideoProtocol(protocol) || protocol == tack2aiTopazProtocol {
		video = DefaultModelCapabilityConfigForModel(protocol, modelName).Video
		if input.Video.Processing != nil {
			video.Processing.MaxSourceSeconds = input.Video.Processing.MaxSourceSeconds
		}
		if usesTencentMPSResolutionTiers(protocol, input) {
			video.Resolutions = input.Video.Resolutions
			video.DefaultResolution = input.Video.DefaultResolution
		}
	}
	if protocol != "tack2ai-video" && video.Tack2AI != nil {
		copy := *video
		copy.Tack2AI = nil
		video = &copy
	}
	if video.Tack2AI != nil && video.Tack2AI.OutputParameters != nil {
		output := video.Tack2AI.OutputParameters
		if !slices.Contains([]string{"", "generate_audio", "audio"}, output.Audio) || !slices.Contains([]string{"", "watermark", "aigc_watermark"}, output.Watermark) {
			return nil, BadAuthRequest("源点动力视频输出参数映射无效")
		}
		if video.GenerateAudio.Supported && output.Audio == "" || video.Watermark.Supported && output.Watermark == "" {
			return nil, BadAuthRequest("源点动力模型目录未声明所选的声音或水印开关")
		}
	}
	if strings.TrimSpace(protocol) == "autodl-comfyui" {
		var err error
		video, err = normalizeAutoDLVideoScreenSpec(video, modelName)
		if err != nil {
			return nil, err
		}
	}
	resolvedVideo := *video
	resolvedVideo.Duration.Automatic = protocol == string(model.ChannelInterfaceTencentVODVS) && isTencentVODHappyWan(modelName)
	resolvedVideo.References.MiddleFrames = protocol == string(model.ChannelInterfaceTencentVODVS) && (modelName == "kling-video-v4" || modelName == "kling-video-v4-omni")
	if protocol != string(model.ChannelInterfaceTencentVODVS) || !slices.Contains(resolvedVideo.Operations, "image_to_video") || !slices.Contains(resolvedVideo.Operations, "first_last_frame") {
		resolvedVideo.References.AllowLastFrameOnly = false
	}
	if protocol == string(model.ChannelInterfaceTencentVODVS) && slices.Contains(resolvedVideo.Operations, "extend") {
		resolvedVideo.Operations = slices.DeleteFunc(slices.Clone(resolvedVideo.Operations), func(operation string) bool { return operation == "extend" })
		if resolvedVideo.DefaultOperation == "extend" && len(resolvedVideo.Operations) > 0 {
			resolvedVideo.DefaultOperation = resolvedVideo.Operations[0]
		}
	}
	if resolvedVideo.References.MaxTotalVideoDuration == nil || resolvedVideo.References.MaxTotalAudioDuration == nil {
		defaults := DefaultModelCapabilityConfigForModel(strings.TrimSpace(protocol), modelName).Video.References
		if resolvedVideo.References.MaxTotalVideoDuration == nil {
			resolvedVideo.References.MaxTotalVideoDuration = defaults.MaxTotalVideoDuration
		}
		if resolvedVideo.References.MaxTotalAudioDuration == nil {
			resolvedVideo.References.MaxTotalAudioDuration = defaults.MaxTotalAudioDuration
		}
	}
	resolvedVideo.ModeLimits = nil
	resolvedVideo.Draft = nil
	resolvedVideo.providerID, resolvedVideo.providerModel = protocol, modelName
	if registry != nil {
		if adapter, ok := registry.Resolve(protocol); ok {
			metadata := adapter.Metadata()
			resolvedVideo.referenceContract = metadata.VideoReferences
			if metadata.VideoReferences != nil && metadata.VideoReferences.FramePolicy != nil {
				resolvedVideo.References.FramePolicy = metadata.VideoReferences.FramePolicy
			}
			resolvedVideo.ModeLimits = metadata.VideoModes[modelName]
			if draft, ok := metadata.VideoDrafts[modelName]; ok {
				draft.Resolution = videoResolutionNameRequest(&resolvedVideo, draft.Resolution)
				finalResolutions := make([]string, 0, len(draft.FinalResolutions))
				for _, resolution := range draft.FinalResolutions {
					if allowed := videoResolutionNameRequest(&resolvedVideo, resolution); allowed != "" && allowed != draft.Resolution && !slices.Contains(finalResolutions, allowed) {
						finalResolutions = append(finalResolutions, allowed)
					}
				}
				draft.FinalResolutions = finalResolutions
				if draft.Resolution != "" && len(finalResolutions) > 0 {
					resolvedVideo.Draft = &draft
				}
			}
			if err := validateDeclaredVideoProfile(&resolvedVideo, metadata, modelName); err != nil {
				return nil, err
			}
		}
	}
	if protocol == string(model.ChannelInterfaceTencentVODVS) && modelName == "kling-video-v4-flash" {
		resolvedVideo.ModeLimits = map[string]protocolcontract.VideoModeLimit{
			"image_to_video": {MaxImages: 1, InputRoles: []string{"first_frame"}, Ratios: slices.Clone(resolvedVideo.Ratios)},
		}
	}
	value := &ModelCapabilityConfig{Version: 1, MediaTransport: transport, Video: &resolvedVideo}
	if err := validateVideoCapabilityConfig(value.Video); err != nil {
		return nil, err
	}
	return value, nil
}

func validateDeclaredVideoProfile(video *VideoCapabilityConfig, metadata protocolcontract.Metadata, modelName string) error {
	if len(metadata.VideoModes) == 0 {
		return nil
	}
	if len(video.ModeLimits) == 0 {
		return BadAuthRequest("当前插件版本未声明视频型号 " + modelName)
	}
	for _, operation := range video.Operations {
		if _, ok := video.ModeLimits[operation]; !ok {
			return BadAuthRequest("当前插件版本的该型号不支持生成模式 " + operation)
		}
	}
	allowedRatios := make(map[string]bool)
	rawAudioAllowed := false
	for _, mode := range video.ModeLimits {
		for _, ratio := range mode.Ratios {
			allowedRatios[ratio] = true
		}
		rawAudioAllowed = rawAudioAllowed || mode.InputRoles == nil || containsCapabilityString(mode.InputRoles, "reference_audio")
	}
	if !rawAudioAllowed && video.References.MaxAudios > 0 {
		return BadAuthRequest("当前插件版本的该型号不接受音频文件引用")
	}
	for _, ratio := range video.Ratios {
		if !allowedRatios[ratio] {
			return BadAuthRequest("当前插件版本的该型号不支持画面比例 " + ratio)
		}
	}
	output, ok := metadata.VideoOutputs[modelName]
	if !ok {
		return nil
	}
	if output.GenerateAudio != nil && !*output.GenerateAudio && video.GenerateAudio.Supported {
		return BadAuthRequest("当前插件版本的该型号不提供生成声音开关")
	}
	for _, resolution := range video.Resolutions {
		if !containsCapabilityString(output.Resolutions, resolution) {
			return BadAuthRequest("当前插件版本的该型号不支持分辨率 " + resolution)
		}
	}
	seconds := video.Duration.Values
	if video.Duration.Selection == "range" {
		seconds = []int{video.Duration.Min, video.Duration.Max}
	}
	for _, value := range seconds {
		if value < output.MinSeconds || value > output.MaxSeconds {
			return BadAuthRequest(fmt.Sprintf("当前插件版本的该型号支持 %d–%d 秒", output.MinSeconds, output.MaxSeconds))
		}
	}
	return nil
}

// normalizeLegacyImageResolutionConfig projects legacy values only for protocols whose
// shipped contracts prove that these exact quality values represented resolution tiers.
// The projection is in-memory; persisted capabilities and historical task inputs are untouched.
func normalizeLegacyImageResolutionConfig(protocol string, image *ImageCapabilityConfig) {
	if image == nil || image.Resolution.Supported || !image.Quality.Supported {
		return
	}
	allowed := legacyImageResolutionTiers(protocol)
	if len(allowed) == 0 {
		return
	}
	values := make([]string, 0, len(image.Quality.Values))
	for _, value := range image.Quality.Values {
		value = strings.ToLower(strings.TrimSpace(value))
		if !allowed[value] {
			return
		}
		values = append(values, value)
	}
	defaultValue := strings.ToLower(strings.TrimSpace(image.Quality.Default))
	if len(values) == 0 || !allowed[defaultValue] || !containsCapabilityString(values, defaultValue) {
		return
	}
	image.Resolution = ImageResolutionConfig{Supported: true, Values: values, Default: defaultValue}
	image.Quality = ImageQualityConfig{Supported: false, Values: []string{}, Default: "auto"}
}

func legacyImageResolutionProtocol(protocol string) bool {
	return len(legacyImageResolutionTiers(protocol)) > 0
}

func legacyImageResolutionTiers(protocol string) map[string]bool {
	switch strings.TrimSpace(protocol) {
	case string(model.ChannelInterfaceGrokImage):
		return map[string]bool{"1k": true, "2k": true}
	case "agnes-image":
		return map[string]bool{"1k": true, "2k": true, "4k": true}
	case "km-kemei-seedream":
		return map[string]bool{"1k": true, "1.5k": true, "2k": true}
	default:
		return nil
	}
}

// normalizeLegacyImageResolutionRequest adapts only old request fields for the same
// proven protocols. Other plugins retain their own quality semantics.
func normalizeLegacyImageResolutionRequest(protocol string, capability *ModelCapabilityConfig, config map[string]any) string {
	if capability == nil || capability.Image == nil || !capability.Image.Resolution.Supported || capability.Image.Quality.Supported {
		return ""
	}
	imageResolutionProtocol := strings.TrimSpace(protocol) == string(model.ChannelInterfaceGrokImage) || strings.TrimSpace(protocol) == "agnes-image" || strings.Contains(strings.TrimSpace(protocol), "seedream")
	if !imageResolutionProtocol {
		return ""
	}
	legacy := strings.TrimSpace(metadataString(config, "quality"))
	if !containsCapabilityString(capability.Image.Resolution.Values, legacy) {
		return ""
	}
	if strings.TrimSpace(metadataString(config, "imageResolution")) != "" {
		delete(config, "quality")
		return ""
	}
	config["imageResolution"] = legacy
	delete(config, "quality")
	return legacy
}

func applyModelSpecificVideoCapability(profile *VideoCapabilityConfig, protocol string, modelName string) *VideoCapabilityConfig {
	if profile == nil || model.ChannelInterfaceType(strings.TrimSpace(protocol)) != model.ChannelInterfaceAgnesVideo {
		return profile
	}
	normalizedModel := strings.ToLower(strings.TrimSpace(modelName))
	if normalizedModel != "agnes-video-2.5" && normalizedModel != "agnes-video-2.5-flash" {
		return profile
	}
	value := *profile
	value.References = profile.References
	flash := normalizedModel == "agnes-video-2.5-flash"
	value.References.MaxImages = 9
	value.References.MaxVideos = 3
	value.References.MaxAudios = 3
	value.References.MaxVideoBytes = 200 * 1024 * 1024
	value.References.MaxTotalVideoDuration = ptr(15)
	value.References.MaxAudioBytes = 15 * 1024 * 1024
	value.References.MaxTotalAudioDuration = ptr(15)
	if flash {
		value.References.MaxImages = 5
		value.References.MaxVideos = 0
		value.References.MaxVideoBytes = 0
		value.References.MaxTotalVideoDuration = nil
	}
	value.Duration = VideoDurationConfig{Selection: "range", Min: 4, Max: 12, Step: 1, Default: 5}
	value.Ratios = []string{"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}
	value.DefaultRatio = "16:9"
	value.Resolutions = []string{"720P", "960P", "2K"}
	if flash {
		value.Resolutions = []string{"720P"}
	}
	value.DefaultResolution = "720P"
	value.GenerateAudio = VideoBooleanConfig{Supported: false, Default: false}
	value.Watermark = VideoBooleanConfig{Supported: false, Default: false}
	value.Operations = []string{"text_to_video", "image_to_video", "reference_to_video", "audio_to_video"}
	value.DefaultOperation = "text_to_video"
	return &value
}

// CapabilitySpecFromModelCapabilityConfig 将渠道模型的真实供应能力投影为路由能力规格。
// 渠道模型能力参数是唯一事实来源，前台模型供应线路直接引用该规格。
func CapabilitySpecFromModelCapabilityConfig(config *ModelCapabilityConfig, capability string) (CapabilitySpec, error) {
	spec := CapabilitySpec{Version: 1, Capability: capability, Inputs: map[string]InputConstraint{}, Options: map[string]OptionConstraint{}}
	if capability == "audio" {
		if config != nil && config.Audio != nil {
			audio := config.Audio
			addInputConstraint(spec.Inputs, "image", 0, audio.MaxImages)
			addInputConstraint(spec.Inputs, "audio", 0, audio.MaxAudios)
		}
		return spec, nil
	}
	if config == nil {
		switch capability {
		case "text":
			return spec, BadAuthRequest("渠道文本模型尚未配置能力参数")
		case "image":
			return spec, BadAuthRequest("渠道图片模型尚未配置能力参数")
		case "video":
			return spec, BadAuthRequest("渠道视频模型尚未配置能力参数")
		default:
			return spec, BadAuthRequest("渠道模型尚未配置能力参数")
		}
	}
	switch capability {
	case "text":
		if config.Text == nil {
			return spec, BadAuthRequest("渠道文本模型尚未配置能力参数")
		}
		addInputConstraint(spec.Inputs, "image", 0, config.Text.References.MaxImages)
		addInputConstraint(spec.Inputs, "video", 0, config.Text.References.MaxVideos)
	case "image":
		if config.Image == nil {
			return spec, BadAuthRequest("渠道图片模型尚未配置能力参数")
		}
		image := config.Image
		if image.Processing == imageUpscaleOperation {
			spec.Operations = []string{imageUpscaleOperation}
			addInputConstraint(spec.Inputs, "image", 1, 1)
		} else {
			addInputConstraint(spec.Inputs, "image", 0, image.References.MaxImages)
		}
		if image.References.MaskSupported {
			addInputConstraint(spec.Inputs, "mask", 0, 1)
		}
		if image.Size.Parameter != "none" {
			spec.Options["size"] = imageSizeOptionConstraint(image.Size)
			spec.ImageSize = capabilityImageSizeFromConfig(image.Size)
			if image.Parameters != nil && !image.Resolution.Supported {
				size := image.Size
				size.Presets = activeImageSizePresets(image)
				spec.ImageSize = capabilityImageSizeFromConfig(size)
			}
		}
		if image.Resolution.Supported {
			spec.Options["imageResolution"] = anyValues(image.Resolution.Values)
		}
		if image.Quality.Supported {
			spec.Options["quality"] = anyValues(image.Quality.Values)
		}
		if image.TransparentBackground.Supported {
			spec.Options["transparentBackground"] = boolValues(true)
		} else {
			spec.Options["transparentBackground"] = boolValues(false)
		}
		spec.Options["count"] = numericRange(1, float64(image.MaxOutputs), 1)
		if image.Parameters != nil {
			spec.Options = imageParameterConstraints(image.Parameters)
			spec.ImageParameters = publicImageParameters(image.Parameters)
		}
	case "video":
		if config.Video == nil {
			return spec, BadAuthRequest("渠道视频模型尚未配置能力参数")
		}
		video := config.Video
		spec.Operations = append([]string(nil), video.Operations...)
		addInputConstraint(spec.Inputs, "image", video.References.MinImages, video.References.MaxImages)
		addInputConstraint(spec.Inputs, "video", 0, video.References.MaxVideos)
		addInputConstraint(spec.Inputs, "audio", 0, video.References.MaxAudios)
		duration := video.Duration
		if duration.Selection == "enum" || duration.Automatic {
			var values []any
			if duration.Automatic {
				values = append(values, -1)
			}
			for _, seconds := range duration.Values {
				values = append(values, seconds)
			}
			if duration.Selection != "enum" && duration.Step > 0 {
				for seconds := duration.Min; seconds <= duration.Max; seconds += duration.Step {
					values = append(values, seconds)
				}
			}
			spec.Options["videoSeconds"] = OptionConstraint{Values: values}
		} else {
			spec.Options["videoSeconds"] = numericRange(float64(duration.Min), float64(duration.Max), float64(duration.Step))
		}
		if len(video.Ratios) > 0 {
			spec.Options["size"] = anyValues(video.Ratios)
		}
		if len(video.Resolutions) > 0 {
			spec.Options["vquality"] = anyValues(video.Resolutions)
		}
		if video.Processing != nil {
			// 处理类模型的 videoSeconds 是服务端测得的源时长，fpsBand 只用于价格档选择。
			spec.Options["videoSeconds"] = numericRange(1, float64(videoProcessingMaxSourceSeconds(video)), 1)
			if video.DefaultOperation != VideoProcessingOperationDepth && video.DefaultOperation != VideoProcessingOperationEraseSubtitles {
				spec.Options["fpsBand"] = anyValues(videoProcessingFPSBands)
			}
		}
		if video.GenerateAudio.Supported {
			spec.Options["videoGenerateAudio"] = boolValues(true)
		} else {
			spec.Options["videoGenerateAudio"] = boolValues(false)
		}
		if video.Watermark.Supported {
			spec.Options["videoWatermark"] = boolValues(true)
		} else {
			spec.Options["videoWatermark"] = boolValues(false)
		}
	default:
		return spec, BadAuthRequest("未知模型能力类型")
	}
	return spec, nil
}

func validateTack2AIAudioCapability(audio *AudioCapabilityConfig, protocol string) error {
	if protocol == tack2aiAudioTaskProtocol && (audio.VoiceRequired || audio.VoiceDefault != "" || len(audio.Voices) != 0 || audio.InstructionsSupported) {
		return BadAuthRequest("异步音频协议不支持独立音色或声音指令")
	}
	if audio.MaxInputChars < 0 || audio.MaxInputChars > 1000000 || audio.MaxImages < 0 || audio.MaxImages > 100 ||
		audio.MaxAudios < 0 || audio.MaxAudios > 100 || audio.MaxReferences < 0 || audio.MaxReferences > 100 {
		return BadAuthRequest("语音模型输入限制无效")
	}
	switch audio.ReferenceEncoding {
	case "":
		if audio.MaxImages+audio.MaxAudios+audio.MaxReferences != 0 {
			return BadAuthRequest("语音模型未声明参考素材的编码")
		}
	case "metadata.references", "audio-tasks":
		if (audio.ReferenceEncoding == "audio-tasks") != (protocol == tack2aiAudioTaskProtocol) {
			return BadAuthRequest("音频参考素材编码与调用协议不匹配")
		}
		if audio.MaxReferences < 1 || audio.MaxImages+audio.MaxAudios < 1 {
			return BadAuthRequest("语音参考素材数量无效")
		}
	default:
		return BadAuthRequest("当前语音协议不支持此参考素材编码")
	}
	if len(audio.Voices) > 512 || len(audio.Formats) > 32 || len(audio.VoiceDefault) > 4096 ||
		audio.VoiceDefault != "" && len(audio.Voices) > 0 && !slices.Contains(audio.Voices, audio.VoiceDefault) ||
		audio.FormatDefault != "" && len(audio.Formats) > 0 && !slices.Contains(audio.Formats, audio.FormatDefault) {
		return BadAuthRequest("语音音色或格式配置无效")
	}
	for _, limit := range []*float64{audio.SpeedMin, audio.SpeedMax} {
		if limit != nil && (*limit <= 0 || math.IsNaN(*limit) || math.IsInf(*limit, 0)) {
			return BadAuthRequest("语音语速范围无效")
		}
	}
	if audio.SpeedMin != nil && audio.SpeedMax != nil && *audio.SpeedMin > *audio.SpeedMax {
		return BadAuthRequest("语音语速范围无效")
	}
	return nil
}

// imageSizeOptionConstraint 保留可见的标准尺寸/比例，同时用 * 表示允许自定义。
// * 不能替代标准值，否则管理端只能看到一个没有业务含义的通配符。
func imageSizeOptionConstraint(size ImageSizeConfig) OptionConstraint {
	values := make([]string, 0, len(size.Values)+1)
	seen := make(map[string]struct{}, len(size.Values)+1)
	for _, value := range size.Values {
		value = strings.TrimSpace(value)
		if value == "" || value == "*" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		values = append(values, value)
	}
	if size.AllowCustom {
		if len(values) == 0 {
			for _, value := range legacyImageSizeValues() {
				seen[value] = struct{}{}
				values = append(values, value)
			}
		}
		values = append(values, "*")
	}
	return anyValues(values)
}

func capabilityImageSizeFromConfig(size ImageSizeConfig) *CapabilityImageSize {
	if size.Parameter == "" || size.Parameter == "none" {
		return nil
	}
	result := &CapabilityImageSize{Parameter: size.Parameter, AllowCustom: size.AllowCustom}
	for _, preset := range size.Presets {
		tier := strings.ToLower(strings.TrimSpace(preset.Tier))
		ratio := strings.TrimSpace(preset.Ratio)
		value := strings.TrimSpace(preset.Size)
		if ratio == "" || value == "" {
			continue
		}
		result.Presets = append(result.Presets, CapabilityImageSizePreset{
			Size: value, Tier: tier, Ratio: ratio, Width: preset.Width, Height: preset.Height,
		})
	}
	return result
}

func addInputConstraint(inputs map[string]InputConstraint, name string, min int, max int) {
	if min <= 0 && max <= 0 {
		return
	}
	inputs[name] = InputConstraint{Min: min, Max: max}
}
