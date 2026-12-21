package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

type Tack2AIVideoCapability struct {
	Modes                  []string                          `json:"modes"`
	Media                  map[string]Tack2AIVideoMediaLimit `json:"media,omitempty"`
	Conditions             []Tack2AIVideoCondition           `json:"conditions,omitempty"`
	OmniReferenceTaskTypes []string                          `json:"omniReferenceTaskTypes,omitempty"`
	OutputParameters       *tack2aiVideoOutputParameters     `json:"outputParameters,omitempty"`
}

type tack2aiVideoOutputParameters struct {
	Audio     string `json:"audio,omitempty"`
	Watermark string `json:"watermark,omitempty"`
}

type Tack2AIVideoMediaLimit struct {
	Min       *int     `json:"min_items,omitempty"`
	Max       *int     `json:"max_items,omitempty"`
	Allowed   []string `json:"allowed_types,omitempty"`
	Required  []string `json:"required_types,omitempty"`
	Forbidden []string `json:"forbidden_types,omitempty"`
}

type Tack2AIVideoCondition struct {
	Parameter          string                                `json:"parameter"`
	Values             []string                              `json:"values"`
	Limits             map[string]Tack2AIVideoParameterLimit `json:"limits"`
	MaxReferenceVideos *int                                  `json:"maxReferenceVideos,omitempty"`
}

type Tack2AIVideoParameterLimit struct {
	Min    *int     `json:"min,omitempty"`
	Max    *int     `json:"max,omitempty"`
	Values []string `json:"values,omitempty"`
}

func tack2aiVideoCapability(c *tack2aiContract, modes []string) (*Tack2AIVideoCapability, error) {
	v := &Tack2AIVideoCapability{Modes: modes, Media: c.Parameters["mode"].Media}
	if option, ok := c.Parameters["parameters"].Properties["omni_reference_task_type"]; ok {
		v.OmniReferenceTaskTypes = tack2aiStrings(option.Values)
		if string(option.Type) != `"string"` || len(v.OmniReferenceTaskTypes) == 0 || len(v.OmniReferenceTaskTypes) != len(option.Values) {
			return nil, errors.New("视频目录未声明可识别的参考任务类型")
		}
	}
	for _, condition := range c.Conditions {
		var param, equal string
		var oneOf []string
		if json.Unmarshal(condition.When["parameter"], &param) != nil || param == "" ||
			(len(condition.When) != 2) {
			return nil, errors.New("视频目录含无法识别的规格条件")
		}
		if param == "duration" {
			var seconds int
			if json.Unmarshal(condition.When["equals"], &seconds) != nil || seconds < 1 {
				return nil, errors.New("视频目录含无法识别的时长条件")
			}
			oneOf = []string{strconv.Itoa(seconds)}
		} else if raw := condition.When["equals"]; raw != nil {
			if json.Unmarshal(raw, &equal) != nil || equal == "" {
				return nil, errors.New("视频目录含无法识别的规格条件")
			}
			oneOf = []string{equal}
		} else if json.Unmarshal(condition.When["in"], &oneOf) != nil || len(oneOf) == 0 {
			return nil, errors.New("视频目录含无法识别的规格条件")
		}
		if param != "mode" && param != "omni_reference_task_type" && param != "duration" {
			return nil, errors.New("视频目录含乐见画布无法约束的规格条件")
		}
		projected := Tack2AIVideoCondition{Parameter: param, Values: oneOf, Limits: map[string]Tack2AIVideoParameterLimit{}}
		if media := condition.ReferenceMedia; media != nil {
			var counts map[string]*int
			if len(media) != 1 || json.Unmarshal(media["max_items_by_type"], &counts) != nil ||
				len(counts) != 1 || counts["video"] == nil || *counts["video"] < 0 {
				return nil, errors.New("视频目录含乐见画布无法约束的参考素材限制")
			}
			projected.MaxReferenceVideos = counts["video"]
		}
		if len(condition.Parameters) == 0 && projected.MaxReferenceVideos == nil {
			return nil, errors.New("视频目录缺少可识别的条件限制")
		}
		for name, raw := range condition.Parameters {
			var fields map[string]json.RawMessage
			if json.Unmarshal(raw, &fields) != nil {
				return nil, errors.New("视频目录含无法识别的规格限制")
			}
			var limit Tack2AIVideoParameterLimit
			switch name {
			case "duration":
				if len(fields) == 0 || len(fields) != lenKnownFields(fields, "min", "max") || json.Unmarshal(raw, &limit) != nil ||
					limit.Min != nil && *limit.Min < 1 || limit.Max != nil && *limit.Max < 1 {
					return nil, errors.New("视频目录含乐见画布无法表达的时长限制")
				}
			case "ratio", "resolution", "omni_reference_task_type":
				if len(fields) != 1 || json.Unmarshal(fields["values"], &limit.Values) != nil || len(limit.Values) == 0 {
					return nil, errors.New("视频目录含乐见画布无法表达的规格选项限制")
				}
				if name == "omni_reference_task_type" && slices.ContainsFunc(limit.Values, func(value string) bool {
					return !slices.Contains(v.OmniReferenceTaskTypes, value)
				}) {
					return nil, errors.New("视频目录含未声明的参考任务类型")
				}
			default:
				return nil, errors.New("视频目录含乐见画布无法约束的条件参数")
			}
			projected.Limits[name] = limit
		}
		v.Conditions = append(v.Conditions, projected)
	}
	return v, nil
}

func lenKnownFields(fields map[string]json.RawMessage, names ...string) int {
	count := 0
	for _, name := range names {
		if fields[name] != nil {
			count++
		}
	}
	return count
}

// Resolve the public wire mode from the exact image roles used by the adapter.
// The chosen mode travels with the request so the gateway does not infer a
// different mode from an ambiguous reference list.
func tack2aiVideoMode(profile *Tack2AIVideoCapability, input canvasGenerationInput) (string, []string) {
	var kinds []string
	fallback := ""
	if metadataString(input.Metadata, "videoStartFrameNodeId") != "" || metadataString(input.Metadata, "videoEndFrameNodeId") != "" {
		fallback = "reference_image"
	}
	for _, image := range input.ReferenceImages {
		kinds = append(kinds, firstNonEmpty(videoImageRoleOrDefault(input, image, fallback), "reference_image"))
	}
	for range input.ReferenceVideos {
		kinds = append(kinds, "reference_video")
	}
	for range input.ReferenceAudios {
		kinds = append(kinds, "reference_audio")
	}
	switch {
	case len(kinds) == 0:
		return "text_to_video", kinds
	case len(kinds) == 2 && slices.Contains(kinds, "first_frame") && slices.Contains(kinds, "last_frame"):
		return "first_last_frame", kinds
	case len(kinds) == 1 && (kinds[0] == "first_frame" || kinds[0] == "reference_image" &&
		metadataString(input.Metadata, "videoEditOperation") != "reference_to_video" && slices.Contains(profile.Modes, "image_to_video")):
		return "image_to_video", []string{tack2aiSingleImageRole(profile.Media["image_to_video"], kinds[0])}
	default:
		return "multi_ref", kinds
	}
}

func tack2aiSingleImageRole(limit Tack2AIVideoMediaLimit, preferred string) string {
	for _, role := range []string{preferred, "first_frame", "reference_image"} {
		if !slices.Contains(limit.Forbidden, role) && (limit.Allowed == nil || slices.Contains(limit.Allowed, role)) &&
			(len(limit.Required) == 0 || slices.Contains(limit.Required, role)) {
			return role
		}
	}
	return preferred // Admission will reject when no role satisfies the model.
}

func tack2aiVideoRatio(model, mode, ratio string) string {
	if mode == "image_to_video" || mode == "first_last_frame" {
		switch model {
		case "doubao-seedance-2-5-260628", "doubao-seedance-2-5-flash-261115", "minimax h3":
			return "adaptive"
		}
	}
	return ratio
}

func tack2aiVideoReferenceTaskType(input canvasGenerationInput) (string, bool) {
	options := protocolBodyObject(input.Metadata["providerOptions"])
	wire := protocolBodyObject(options["tack2ai-video"])
	raw, present := protocolBodyObject(wire["metadata"])["omni_reference_task_type"]
	taskType, _ := raw.(string)
	return taskType, present
}

func validateTack2AIVideoRequest(profile *VideoCapabilityConfig, input canvasGenerationInput, seconds int) error {
	contract := profile.Tack2AI
	if contract == nil {
		return nil
	}
	// 该型号的目录只声明音频段数，上游按 30.2 秒限制总时长，不能舍入为整秒。
	if strings.EqualFold(strings.TrimSpace(firstNonEmpty(profile.providerModel, input.Config.Model)), "seedance-2.5 stable") {
		var remainingMs int64 = 30_200
		for _, audio := range input.ReferenceAudios {
			if audio.DurationMs > remainingMs {
				return newModelCapabilityArgumentError("referenceNodeIds", "unsupported_value", BadAuthRequest("参考音频总时长不能超过 30.2 秒，请缩短参考音频后重新生成"))
			}
			if audio.DurationMs > 0 {
				remainingMs -= audio.DurationMs
			}
		}
	}
	mode, kinds := tack2aiVideoMode(contract, input)
	if !slices.Contains(contract.Modes, mode) {
		return BadAuthRequest("源点动力模型不支持当前素材对应的生成模式")
	}
	switch metadataString(input.Metadata, "videoEditOperation") {
	case "text_to_video":
		if mode != "text_to_video" {
			return BadAuthRequest("文生视频模式不能提交参考素材")
		}
	case "image_to_video":
		if mode != "image_to_video" && mode != "first_last_frame" {
			return BadAuthRequest("图生视频模式需要有效的首帧或首尾帧")
		}
	case "reference_to_video", "audio_to_video":
		if mode != "multi_ref" {
			return BadAuthRequest("参考生成模式需要有效的参考素材")
		}
	}
	if media, ok := contract.Media[mode]; ok {
		count := len(kinds)
		if media.Min != nil && count < *media.Min || media.Max != nil && count > *media.Max {
			return BadAuthRequest("参考素材数量不符合当前源点动力视频模式")
		}
		for _, kind := range kinds {
			if slices.Contains(media.Forbidden, kind) || media.Allowed != nil && !slices.Contains(media.Allowed, kind) {
				return BadAuthRequest("参考素材类型不符合当前源点动力视频模式")
			}
		}
		for _, kind := range media.Required {
			if !slices.Contains(kinds, kind) {
				return BadAuthRequest("缺少当前源点动力视频模式要求的参考素材")
			}
		}
	}
	ratio := tack2aiVideoRatio(input.Config.Model, mode, firstNonEmpty(input.Config.Size, profile.DefaultRatio))
	resolution := firstNonEmpty(videoResolutionNameRequest(profile, input.Config.VQuality), profile.DefaultResolution)
	taskType, explicit := tack2aiVideoReferenceTaskType(input)
	if explicit && !slices.Contains(contract.OmniReferenceTaskTypes, taskType) {
		return BadAuthRequest("源点动力模型不支持所选参考任务类型")
	}
	actual := map[string]string{"mode": mode, "duration": strconv.Itoa(seconds), "omni_reference_task_type": taskType}
	for _, condition := range contract.Conditions {
		if !slices.Contains(condition.Values, actual[condition.Parameter]) {
			continue
		}
		if maxVideos := condition.MaxReferenceVideos; maxVideos != nil && len(input.ReferenceVideos) > *maxVideos {
			return newModelCapabilityArgumentError("referenceNodeIds", "item_count", BadAuthRequest(fmt.Sprintf("源点动力当前视频规格最多支持 %d 段参考视频", *maxVideos)))
		}
		for _, name := range []string{"duration", "ratio", "resolution", "omni_reference_task_type"} {
			limit := condition.Limits[name]
			allowed := true
			switch name {
			case "duration":
				allowed = (limit.Min == nil || seconds >= *limit.Min) && (limit.Max == nil || seconds <= *limit.Max)
			case "ratio":
				allowed = len(limit.Values) == 0 || slices.Contains(limit.Values, ratio)
			case "resolution":
				allowed = len(limit.Values) == 0 || slices.ContainsFunc(limit.Values, func(value string) bool { return strings.EqualFold(value, resolution) })
			case "omni_reference_task_type":
				allowed = !explicit || len(limit.Values) == 0 || slices.Contains(limit.Values, taskType)
			}
			if !allowed {
				return BadAuthRequest(fmt.Sprintf("所选规格不符合源点动力当前视频模式（%s）的限制", name))
			}
		}
	}
	return nil
}
