package app

import (
	"encoding/json"
	"errors"
	"math"
	"slices"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

var videoDraftReferenceKeys = [...]string{"referenceImages", "referenceVideos", "referenceAudios"}

// 成片沿用样片的参考数量与计费时长。仅在服务端保留计价所需字段，不保留签名链接、名称或内嵌内容。
func keepVideoDraftReferences(input, completed map[string]any) {
	metadata, _ := input["metadata"].(map[string]any)
	frames := canvasGenerationInput{Metadata: metadata}
	images, _ := input["referenceImages"].([]any)
	for _, raw := range images {
		image, _ := raw.(map[string]any)
		frames.ReferenceImages = append(frames.ReferenceImages, providerMedia{ID: stringValue(image["id"]), Role: stringValue(image["role"])})
	}
	roles := protocolVideoImageRoles(frames)
	if frames.videoOperation() == "first_last_frame" && len(roles) == 2 {
		roles[0] = firstNonEmpty(roles[0], "first_frame")
		roles[1] = firstNonEmpty(roles[1], "last_frame")
	}
	for _, key := range videoDraftReferenceKeys {
		items, _ := input[key].([]any)
		if len(items) == 0 {
			continue
		}
		references := make([]map[string]any, 0, len(items))
		for index, raw := range items {
			ref := map[string]any{}
			switch key {
			case "referenceImages":
				switch roles[index] {
				case "first_frame", "middle_frame", "last_frame", "refer_image":
					ref["role"] = roles[index]
				default:
					ref["role"] = "reference_image"
				}
			case "referenceVideos":
				media, _ := raw.(map[string]any)
				ref["role"] = "reference_video"
				if media["role"] == "feature_video" {
					ref["role"] = "feature_video"
				}
				if id := validCanvasResourceID(referenceVideoResourceID(media)); id != "" {
					ref["storageKey"] = "resource:" + id
				}
				if duration, ok := workbenchInteger(media["durationMs"], math.MaxInt); ok {
					ref["durationMs"] = duration
				}
			case "referenceAudios":
				ref["role"] = "reference_audio"
			}
			references = append(references, ref)
		}
		completed[key] = references
	}
}

func (s *Service) prepareVideoDraftTask(userID string, req *CreateTaskRequest, input map[string]any) (*taskProtocolBinding, error) {
	metadata, _ := input["metadata"].(map[string]any)
	delete(metadata, "videoDraftProviderTaskId")
	delete(metadata, "videoDraftRouteId")
	sourceID := metadataString(metadata, "videoDraftSourceTaskId")
	creating, _ := metadata["videoDraft"].(bool)
	if !creating && sourceID == "" {
		return nil, nil
	}
	projectID := firstNonEmpty(req.ProjectID, req.teamCanvasID)
	if req.Type != "canvas_video" || input["mode"] != "video" || projectID == "" || creating && sourceID != "" || taskInputUsesWorkflowProvider(input) {
		return nil, BadAuthRequest("视频样片请求无效")
	}
	if creating {
		return nil, nil
	}
	source, err := s.repo.TaskForUser(firstNonEmpty(req.contentOwnerID, userID), sourceID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, BadAuthRequest("找不到当前画布中已完成的样片任务")
	}
	if err != nil {
		return nil, err
	}
	if source.Type != "canvas_video" || source.Status != model.TaskStatusSucceeded || source.ProjectID != projectID || source.ProviderRequestID == "" {
		return nil, BadAuthRequest("找不到当前画布中已完成的样片任务")
	}
	var originalFields map[string]any
	if err := json.Unmarshal([]byte(source.InputJSON), &originalFields); err != nil || originalFields["mode"] != "video" {
		return nil, BadAuthRequest("原样片任务数据无效")
	}
	originalMetadata, _ := originalFields["metadata"].(map[string]any)
	if draft, _ := originalMetadata["videoDraft"].(bool); !draft {
		return nil, BadAuthRequest("原任务没有使用当前协议创建样片，请重新生成样片")
	}
	binding, err := decodeTaskProtocolBinding(source.ProtocolBindingJSON)
	if err != nil {
		return nil, BadAuthRequest("原样片缺少渠道和协议版本记录")
	}
	if source.LogicalModelID != req.LogicalModelID {
		return nil, BadAuthRequest("生成成片必须使用原样片的模型")
	}
	// 历史记录可能只保留了原订单的参考视频数量。汇总时长不能替代本次选价所需的原资源。
	if source.BillingOrderID != "" && source.Operation != "text_to_video" &&
		originalFields["referenceVideos"] == nil && originalFields["referenceImages"] == nil && originalFields["referenceAudios"] == nil {
		order, err := s.mediaRecoveryOrder(source)
		if err != nil {
			return nil, err
		}
		if order.ReferenceVideoCount > 0 {
			return nil, BadAuthRequest("原样片缺少参考视频计价信息，请重新生成样片")
		}
	}
	// 成片按原样片选价，供应商请求只携带样片 ID 和成片规格。
	config, _ := input["config"].(map[string]any)
	originalConfig := publicTaskGenerationParameters(originalFields)
	if config == nil || len(originalConfig) == 0 {
		return nil, InvalidModelSelection("缺少模型配置")
	}
	for _, key := range []string{"size", "videoSeconds", "videoGenerateAudio", "videoWatermark"} {
		delete(config, key)
		if value, ok := originalConfig[key]; ok {
			config[key] = stringValue(value)
		}
	}
	delete(input, "capabilityOptions")
	for _, key := range videoDraftReferenceKeys {
		delete(input, key)
		if items, exists := originalFields[key]; exists {
			input[key] = items
		}
	}
	req.Operation = source.Operation
	metadata["videoEditOperation"] = source.Operation
	metadata["videoDraftProviderTaskId"] = source.ProviderRequestID
	metadata["videoDraftRouteId"] = source.RouteID
	return &binding, nil
}

func requireSameVideoDraftBinding(original taskProtocolBinding, currentJSON string) error {
	current, err := decodeTaskProtocolBinding(currentJSON)
	if err != nil || current.ChannelID != original.ChannelID || current.ChannelModelID != original.ChannelModelID ||
		current.ProviderID != original.ProviderID || current.Digest != original.Digest ||
		current.ConnectionRef != original.ConnectionRef || current.UpstreamModel != original.UpstreamModel {
		return InvalidModelSelection("原样片的渠道、模型或协议版本已变化，请重新生成样片")
	}
	return nil
}

func validateVideoDraftTask(profile *VideoCapabilityConfig, input canvasGenerationInput, creating bool) error {
	draft := profile.Draft
	if draft == nil {
		return BadAuthRequest("当前模型所绑定的协议未开放样片模式")
	}
	resolution := videoResolutionNameRequest(profile, input.Config.VQuality)
	if !creating {
		if !slices.Contains(draft.FinalResolutions, resolution) {
			return BadAuthRequest("当前模型未开放所选成片分辨率")
		}
		return nil
	}
	if resolution != draft.Resolution {
		return BadAuthRequest("样片必须使用协议声明的分辨率：" + draft.Resolution)
	}
	if referenceOnly, _ := input.Metadata["videoDraftReferenceOnly"].(bool); referenceOnly &&
		(!draft.ReferenceOnly || len(input.ReferenceImages)+len(input.ReferenceVideos)+len(input.ReferenceAudios) == 0) {
		return BadAuthRequest("当前样片需要填写提示词，或提供协议支持的参考素材")
	}
	return validateRegularVideoTask(profile, input)
}
