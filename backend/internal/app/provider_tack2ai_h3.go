package app

import (
	"cmp"
	"errors"
	"maps"
	"slices"

	"yingce/backend/internal/protocol"
)

func applyTack2AIH3VideoContract(spec *protocol.RequestSpec, request protocol.GenerationRequest, irEnabled bool) error {
	return applyTack2AIVideoV1Contract(spec, request, true, irEnabled)
}

func applyTack2AIVideoV1Contract(spec *protocol.RequestSpec, request protocol.GenerationRequest, includeIR bool, irEnabled bool) error {
	original := protocolBodyObject(spec.Body)
	if original == nil || spec.Path != "/v1/videos" {
		return errors.New("源点动力的视频提交入口不匹配")
	}
	native := spec.Headers["X-TD-Contract"] == "td.video.v1"
	if draft := request.VideoDraft; draft != nil && draft.TaskID != "" {
		// 样片升级是独立请求，不能混入常规生成的提示词、时长或参考素材。
		if !native || len(original) != 3 || original["model"] != request.Model ||
			original["draft_task_id"] != draft.TaskID || original["resolution"] != request.Resolution {
			return errors.New("源点动力样片升级请求与插件声明不匹配")
		}
		return nil
	}
	mode := stringValue(request.Extra["tack2aiVideoMode"])
	if mode == "" {
		if len(request.Inputs) != 0 {
			return errors.New("源点动力视频模型缺少参考素材的生成模式，请同步模型能力")
		}
		mode = "text_to_video"
	}
	parameters := map[string]any{}
	if includeIR {
		parameters["context_ir_enabled"] = irEnabled
	}
	output := protocolBodyObject(original["metadata"])
	if native {
		output = protocolBodyObject(original["parameters"])
	}
	if draft := request.VideoDraft; draft != nil && draft.Create {
		if !native || output["draft"] != true {
			return errors.New("源点动力样片创建请求与插件声明不匹配")
		}
		parameters["draft"] = true
	}
	if taskType, ok := request.Extra["tack2aiOmniReferenceTaskType"].(string); ok {
		parameters["omni_reference_task_type"] = taskType
	}
	for _, key := range []string{"aigc_watermark", "watermark", "generate_audio", "audio"} {
		if val, ok := output[key].(bool); ok {
			parameters[key] = val
		}
	}
	body := map[string]any{
		"model": request.Model, "mode": mode, "prompt": original["prompt"],
		"duration": request.Duration, "resolution": request.Resolution,
	}
	if len(parameters) > 0 {
		body["parameters"] = parameters
	}
	ratio := firstNonEmpty(stringValue(request.Extra["tack2aiVideoRatio"]), request.AspectRatio)
	if native {
		ratio = stringValue(original["ratio"])
	}
	if ratio != "" {
		body["ratio"] = ratio
	}
	if len(request.Inputs) > 0 {
		inputs := slices.Clone(request.Inputs)
		slices.SortStableFunc(inputs, func(a, b protocol.MediaReference) int { return cmp.Compare(a.Order, b.Order) })
		media := make([]map[string]string, 0, len(inputs))
		for _, item := range inputs {
			if item.URL == "" {
				return errors.New("源点动力视频模型的参考素材需要可访问的 URL")
			}
			media = append(media, map[string]string{"type": item.Role, "url": item.URL})
		}
		body["input"] = map[string]any{"media": media}
	}
	headers := make(map[string]string, len(spec.Headers)+1)
	maps.Copy(headers, spec.Headers)
	headers["X-TD-Contract"] = "td.video.v1"
	spec.Headers, spec.Body = headers, body
	return nil
}
