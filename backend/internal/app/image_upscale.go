package app

import (
	"fmt"
	"image"
	"math"
	"strings"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

const imageUpscaleOperation = model.TaskOperationImageUpscale
const jiMengImageUpscaleProtocol = "volcengine-jimeng-image-upscale"
const jiMengImageUpscaleMaxBytes = 4_700_000
const tencentMPSImageUpscaleMaxShortEdge = 4320
const mediaKitImageUpscaleMaxBytes = 10_000_000

type mediaKitImageLimits struct {
	minShortEdge  int
	maxShortEdge  int
	maxLongEdge   int
	maxOutputEdge int
	maxMultiple   float64
	maxAspect     int
}

func mediaKitImageUpscaleLimits(protocolID string) (mediaKitImageLimits, bool) {
	switch protocolID {
	case "volcengine-mediakit-enhance-image-standard":
		return mediaKitImageLimits{minShortEdge: 16, maxShortEdge: 1440, maxLongEdge: 2160, maxOutputEdge: 6144, maxMultiple: 8}, true
	case "volcengine-mediakit-enhance-image-professional":
		return mediaKitImageLimits{minShortEdge: 256, maxShortEdge: 2048, maxLongEdge: 2048, maxOutputEdge: 10240, maxMultiple: 30}, true
	case "volcengine-mediakit-enhance-image-max":
		return mediaKitImageLimits{minShortEdge: 64, maxShortEdge: 6240, maxLongEdge: 6240, maxOutputEdge: 10240, maxMultiple: 30, maxAspect: 32}, true
	}
	return mediaKitImageLimits{}, false
}

type ImageUpscaleQuote struct {
	SourceWidth                int   `json:"sourceWidth"`
	SourceHeight               int   `json:"sourceHeight"`
	OutputWidth                int   `json:"outputWidth,omitempty"`
	OutputHeight               int   `json:"outputHeight,omitempty"`
	ReservedAmountMicrocredits int64 `json:"reservedAmountMicrocredits"`
}

func isImageUpscaleProtocol(id string) bool {
	return id == tack2aiImageUpscaleProtocol || imageUpscaleNeedsSourceDimensions(id)
}

func imageUpscaleNeedsSourceDimensions(id string) bool {
	_, mediaKit := mediaKitImageUpscaleLimits(id)
	return id == tencentMPSImageUpscaleProtocol || id == jiMengImageUpscaleProtocol || mediaKit
}

func (s *Service) prepareImageUpscaleTask(ownerID string, input map[string]any, taskType, operation, logicalModelID string) (*ImageUpscaleQuote, error) {
	protocolID := stringValue(inputConfigValue(input, "interfaceType"))
	if !isImageUpscaleProtocol(protocolID) {
		if operation == imageUpscaleOperation {
			return nil, InvalidModelSelection("AI 超分需要系统渠道的图片超分模型")
		}
		return nil, nil
	}
	if taskType != "canvas_image" || operation != imageUpscaleOperation || logicalModelID != "" || stringValue(inputConfigValue(input, "channelId")) == "" {
		return nil, InvalidModelSelection("图片超分模型仅供画布 AI 超分工具使用")
	}
	images, _ := input["referenceImages"].([]any)
	if len(images) != 1 {
		return nil, BadAuthRequest("AI 超分需要一张源图片")
	}
	source, _ := images[0].(map[string]any)
	key := strings.TrimSpace(stringValue(source["storageKey"]))
	resourceID, stored := strings.CutPrefix(key, "resource:")
	if !stored || resourceID == "" {
		return nil, BadAuthRequest("请先将源图片保存到资源存储")
	}
	resource, err := s.imageUpscaleSource(ownerID, resourceID)
	if err != nil {
		return nil, err
	}
	if protocolID == tack2aiImageUpscaleProtocol && resource.Size > tack2aiUpscaleMaxBytes {
		return nil, BadAuthRequest("源图片大小不能超过 6 MiB")
	}
	if imageUpscaleNeedsSourceDimensions(protocolID) {
		intent := ModelRequestIntentFromTaskInput(input, taskType, operation)
		return s.estimateImageUpscale(ownerID, resource, protocolID, intent.Options["multiple"])
	}
	return nil, nil
}

func (s *Service) imageUpscaleSource(ownerID string, resourceID string) (*model.Resource, error) {
	resource, err := assets.ReferenceResource(s.repo, ownerID, resourceID)
	if err != nil || resource.Status != model.ResourceStatusReady {
		return nil, BadAuthRequest("源图片未上传完成或无权访问")
	}
	switch strings.ToLower(resource.MimeType) {
	case "image/png", "image/jpeg", "image/webp":
	default:
		return nil, BadAuthRequest("AI 超分支持 PNG、JPEG 或 WebP 图片")
	}
	return resource, nil
}

func (s *Service) estimateImageUpscale(ownerID string, resource *model.Resource, protocolID string, rawMultiple any) (*ImageUpscaleQuote, error) {
	limits, mediaKit := mediaKitImageUpscaleLimits(protocolID)
	multiple, ok := numericScalar(rawMultiple)
	if protocolID == jiMengImageUpscaleProtocol {
		if resource.Size > jiMengImageUpscaleMaxBytes {
			return nil, BadAuthRequest("即梦智能超清的源图片不能超过 4.7 MB")
		}
	} else if mediaKit {
		if !ok || !(multiple >= 1 && multiple <= limits.maxMultiple) {
			return nil, BadAuthRequest("所选放大倍数超出火山 MediaKit 模型范围")
		}
		if resource.Size > mediaKitImageUpscaleMaxBytes {
			return nil, BadAuthRequest("火山 MediaKit 源图片不能超过 10 MB")
		}
	} else if !ok || (multiple != 1.5 && multiple != 2) {
		return nil, BadAuthRequest("请选择 1.5× 或 2× 放大倍数")
	}
	// 资源记录的尺寸也可能来自客户端，费用以源文件的真实尺寸为依据。
	stream, err := s.openResourceRange(ownerID, resource, "")
	if err != nil {
		return nil, BadAuthRequest("无法读取原图尺寸，请重新上传图片")
	}
	defer stream.Body.Close()
	source, format, err := image.DecodeConfig(stream.Body)
	if err != nil || source.Width <= 0 || source.Height <= 0 {
		return nil, BadAuthRequest("无法读取原图尺寸，请重新上传图片")
	}
	if protocolID == jiMengImageUpscaleProtocol {
		if format != "png" && format != "jpeg" {
			return nil, BadAuthRequest("即梦智能超清仅支持 PNG 或 JPEG 图片")
		}
		short, long := min(source.Width, source.Height), max(source.Width, source.Height)
		if long > 4096 || long > short*3 {
			return nil, BadAuthRequest("即梦智能超清要求源图宽高不超过 4096 像素，宽高比在 1:3 到 3:1 之间")
		}
		return &ImageUpscaleQuote{SourceWidth: source.Width, SourceHeight: source.Height}, nil
	}
	if mediaKit {
		short, long := min(source.Width, source.Height), max(source.Width, source.Height)
		if short < limits.minShortEdge || short > limits.maxShortEdge || long > limits.maxLongEdge {
			return nil, BadAuthRequest(fmt.Sprintf("此火山 MediaKit 模型要求原图短边 %d–%d 像素、长边不超过 %d 像素", limits.minShortEdge, limits.maxShortEdge, limits.maxLongEdge))
		}
		if limits.maxAspect > 0 && long > short*limits.maxAspect {
			return nil, BadAuthRequest("火山 MediaKit 大模型增强版要求原图长短边之比不超过 32:1")
		}
	}
	width, height := int(math.Round(float64(source.Width)*multiple)), int(math.Round(float64(source.Height)*multiple))
	if mediaKit && max(width, height) > limits.maxOutputEdge {
		return nil, BadAuthRequest(fmt.Sprintf("预计输出长边超过 %d 像素，请降低放大倍数或使用尺寸更小的原图", limits.maxOutputEdge))
	}
	if !mediaKit && min(width, height) > tencentMPSImageUpscaleMaxShortEdge {
		return nil, BadAuthRequest("预计输出短边超过 4320 像素，请降低放大倍数或使用尺寸更小的原图")
	}
	return &ImageUpscaleQuote{SourceWidth: source.Width, SourceHeight: source.Height, OutputWidth: width, OutputHeight: height}, nil
}
