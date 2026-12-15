package app

import (
	"fmt"
	"image"
	"math"
	"strings"

	"yingce/backend/internal/model"
)

const imageUpscaleOperation = "image_upscale"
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
	OutputWidth                int   `json:"outputWidth"`
	OutputHeight               int   `json:"outputHeight"`
	ReservedAmountMicrocredits int64 `json:"reservedAmountMicrocredits"`
}

func (s *Service) validateMediaKitImageUpscaleTask(ownerID string, input map[string]any, taskType, operation, logicalModelID string) error {
	protocolID := stringValue(inputConfigValue(input, "interfaceType"))
	if _, mediaKit := mediaKitImageUpscaleLimits(protocolID); !mediaKit {
		if operation == imageUpscaleOperation {
			return InvalidModelSelection("AI 超分需要系统渠道的图片超分模型")
		}
		return nil
	}
	if taskType != "canvas_image" || operation != imageUpscaleOperation || logicalModelID != "" || stringValue(inputConfigValue(input, "channelId")) == "" {
		return InvalidModelSelection("图片超分模型仅供画布 AI 超分工具使用")
	}
	images, _ := input["referenceImages"].([]any)
	if len(images) != 1 {
		return BadAuthRequest("AI 超分需要一张源图片")
	}
	source, _ := images[0].(map[string]any)
	id, stored := strings.CutPrefix(strings.TrimSpace(stringValue(source["storageKey"])), "resource:")
	if !stored || id == "" {
		return BadAuthRequest("请先将源图片保存到资源存储")
	}
	resource, err := s.imageUpscaleSource(ownerID, id)
	if err != nil {
		return err
	}
	intent := ModelRequestIntentFromTaskInput(input, taskType, operation)
	_, err = s.estimateImageUpscale(ownerID, resource, protocolID, intent.Options["multiple"])
	return err
}

func (s *Service) imageUpscaleSource(ownerID string, resourceID string) (*model.Resource, error) {
	resource, err := s.resourceForUserOrOfficial(ownerID, resourceID)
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
	limits, _ := mediaKitImageUpscaleLimits(protocolID)
	multiple, ok := numericScalar(rawMultiple)
	if !ok || !(multiple >= 1 && multiple <= limits.maxMultiple) {
		return nil, BadAuthRequest("所选放大倍数超出火山 MediaKit 模型范围")
	}
	if resource.Size > mediaKitImageUpscaleMaxBytes {
		return nil, BadAuthRequest("火山 MediaKit 源图片不能超过 10 MB")
	}
	// 资源记录的尺寸也可能来自客户端，费用以源文件的真实尺寸为依据。
	stream, err := s.openResourceRange(ownerID, resource, "")
	if err != nil {
		return nil, BadAuthRequest("无法读取原图尺寸，请重新上传图片")
	}
	defer stream.Body.Close()
	source, _, err := image.DecodeConfig(stream.Body)
	if err != nil || source.Width <= 0 || source.Height <= 0 {
		return nil, BadAuthRequest("无法读取原图尺寸，请重新上传图片")
	}
	short, long := min(source.Width, source.Height), max(source.Width, source.Height)
	if short < limits.minShortEdge || short > limits.maxShortEdge || long > limits.maxLongEdge {
		return nil, BadAuthRequest(fmt.Sprintf("此火山 MediaKit 模型要求原图短边 %d–%d 像素、长边不超过 %d 像素", limits.minShortEdge, limits.maxShortEdge, limits.maxLongEdge))
	}
	if limits.maxAspect > 0 && long > short*limits.maxAspect {
		return nil, BadAuthRequest("火山 MediaKit 大模型增强版要求原图长短边之比不超过 32:1")
	}
	width, height := int(math.Round(float64(source.Width)*multiple)), int(math.Round(float64(source.Height)*multiple))
	if max(width, height) > limits.maxOutputEdge {
		return nil, BadAuthRequest(fmt.Sprintf("预计输出长边超过 %d 像素，请降低放大倍数或使用尺寸更小的原图", limits.maxOutputEdge))
	}
	return &ImageUpscaleQuote{SourceWidth: source.Width, SourceHeight: source.Height, OutputWidth: width, OutputHeight: height}, nil
}
