package app

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound"
	"yingce/backend/internal/protocol"
)

const tencentVODBaseURL = "https://vod.tencentcloudapi.com"
const tencentVODInternationalBaseURL = "https://vod.intl.tencentcloudapi.com"

// Stored in administrator-only channel metadata. Never forwarded as an HTTP header.
const tencentVODAppIDHeader = "X-Lj-Tencent-Vod-App-Id"

func isTencentVODBaseURL(value string) bool {
	value = strings.TrimSuffix(strings.TrimSpace(value), "/")
	return value == tencentVODBaseURL || value == tencentVODInternationalBaseURL
}

func splitTencentVODChannelHeaders(headers []OutboundHeader) ([]OutboundHeader, int64, error) {
	original := make([]OutboundHeader, 0, len(headers))
	var appID int64
	for _, header := range headers {
		if !strings.EqualFold(strings.TrimSpace(header.Name), tencentVODAppIDHeader) {
			original = append(original, header)
			continue
		}
		n, err := strconv.ParseUint(strings.TrimSpace(header.Value), 10, 32)
		if err != nil || n == 0 || appID != 0 {
			return nil, 0, BadAuthRequest("请填写有效的腾讯云点播应用 ID")
		}
		appID = int64(n)
	}
	return original, appID, nil
}

func tencentVODModelVersion(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	for _, prefix := range []string{"vs-", "doubao-seedance-", "tencent-seedance-"} {
		value = strings.TrimPrefix(value, prefix)
	}
	for _, suffix := range []string{"-260128", "-260615", "-260628"} {
		value = strings.TrimSuffix(value, suffix)
	}
	value = strings.NewReplacer("2-0", "2.0", "2-5", "2.5").Replace(value)
	if !slices.Contains([]string{"2.0", "2.0-fast", "2.0-mini", "2.5"}, value) {
		return "", InvalidModelSelection("腾讯 VOD VS 仅支持 2.0、2.0-fast、2.0-mini 和 2.5")
	}
	return value, nil
}

func isTencentVODEditOperation(operation string) bool {
	return videoSourceTaskType(strings.TrimSpace(operation)) == "edit"
}

func validateTencentVODEditSourceDuration(milliseconds int64) error {
	if milliseconds < 4_000 || milliseconds > 30_000 {
		return InvalidModelSelection("腾讯 VOD VS 待编辑视频的实际时长须在 4～30 秒之间")
	}
	return nil
}

// Keep a positive estimate for admission and billing. The provider adapter sends -1 for edits.
func (s *Service) applyTencentVODEditBillingSettings(config map[string]any, input map[string]any, contentOwnerID string) error {
	videos, _ := input["referenceVideos"].([]any)
	if len(videos) != 1 {
		return InvalidModelSelection("腾讯 VOD VS 视频编辑需要一条待编辑视频")
	}
	video, _ := videos[0].(map[string]any)
	duration, _ := strconv.ParseInt(fmt.Sprint(video["durationMs"]), 10, 64)
	if contentOwnerID != "" {
		var err error
		duration, err = s.measureReferenceVideoMillis(contentOwnerID, videos)
		if err != nil {
			return err
		}
		video["durationMs"] = duration
	}
	if err := validateTencentVODEditSourceDuration(duration); err != nil {
		return err
	}
	config["size"] = "adaptive"
	config["videoSeconds"] = strconv.FormatInt((duration+999)/1000, 10)
	return nil
}

func tencentVODLimits(version string) (seconds, images, videos, audios int, resolutions []string) {
	seconds, images, videos, audios = 15, 9, 3, 3
	resolutions = []string{"480P", "720P"}
	switch version {
	case "2.0":
		resolutions = append(resolutions, "1080P", "4K")
	case "2.5":
		seconds, images, videos, audios = 30, 30, 10, 10
		resolutions = append(resolutions, "1080P")
	}
	return
}

type tencentVODRequest struct {
	SubAppID     int64            `json:"SubAppId"`
	ModelName    string           `json:"ModelName"`
	ModelVersion string           `json:"ModelVersion"`
	Prompt       string           `json:"Prompt,omitempty"`
	Output       tencentVODOutput `json:"OutputConfig"`
	Files        []tencentVODFile `json:"FileInfos,omitempty"`
	ExtInfo      string           `json:"ExtInfo,omitempty"`
}

type tencentVODOutput struct {
	StorageMode     string `json:"StorageMode"`
	Duration        int    `json:"Duration,omitempty"`
	Resolution      string `json:"Resolution"`
	AspectRatio     string `json:"AspectRatio,omitempty"`
	AudioGeneration string `json:"AudioGeneration,omitempty"`
	LogoAdd         string `json:"LogoAdd,omitempty"`
	Seed            *int64 `json:"Seed,omitempty"`
}

type tencentVODFile struct {
	Category      string `json:"Category"`
	Usage         string `json:"Usage"`
	Type          string `json:"Type"`
	URL           string `json:"Url"`
	ReferenceType string `json:"ReferenceType,omitempty"`
}

func setTencentVODRequestScope(config *providerConfig, request *protocol.GenerationRequest) error {
	if config.ChannelID == "" || config.tencentVODAppID <= 0 || !isTencentVODBaseURL(config.BaseURL) {
		return BadAuthRequest("腾讯 VOD 仅支持管理员设置应用 ID 的腾讯云官方系统渠道")
	}
	// User metadata and custom HTTP headers cannot choose the app or override Tencent's Action/Version.
	config.BaseURL, config.Headers = strings.TrimSuffix(strings.TrimSpace(config.BaseURL), "/"), nil
	if request.Extra == nil {
		request.Extra = map[string]any{}
	}
	request.Extra["tencentVodAppId"] = config.tencentVODAppID
	return nil
}

func prepareTencentVODRequest(config *providerConfig, request *protocol.GenerationRequest) error {
	if err := setTencentVODRequestScope(config, request); err != nil {
		return err
	}
	if name, version := tencentVODAdditionalVideoModel(request.Model); name != "" {
		return prepareTencentVODAdditionalVideoRequest(config, request, name, version)
	}
	version, err := tencentVODModelVersion(request.Model)
	if err != nil {
		return err
	}
	maxSeconds, maxImages, maxVideos, maxAudios, resolutions := tencentVODLimits(version)
	seed, taskType, extInfo, err := tencentVODOptions(request, version)
	if err != nil {
		return err
	}
	resolution := strings.ToUpper(firstNonEmpty(request.Resolution, "720P"))
	if resolution == "AUTO" {
		resolution = "720P"
	}
	if !slices.Contains(resolutions, resolution) {
		return InvalidModelSelection("该腾讯 VOD VS 模型不支持所选分辨率")
	}
	ratio := strings.ToLower(firstNonEmpty(request.AspectRatio, "adaptive"))
	duration := request.Duration
	if taskType == "edit" {
		duration, ratio = -1, "adaptive"
	} else if ratio == "auto" {
		ratio = "adaptive"
	}
	if duration == 0 {
		raw := stringValue(request.Extra["videoSeconds"])
		if raw == "" || raw == "auto" || raw == "-1" {
			duration = -1
		} else {
			return InvalidModelSelection("腾讯 VOD VS 需要固定秒数或自动时长")
		}
	}
	if duration != -1 && (duration < 4 || duration > maxSeconds) {
		return InvalidModelSelection(fmt.Sprintf("该腾讯 VOD VS 模型仅支持 4–%d 秒或自动时长", maxSeconds))
	}
	if !slices.Contains([]string{"21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"}, ratio) {
		return InvalidModelSelection("腾讯 VOD VS 不支持所选画幅")
	}
	if len(request.Images) > maxImages || len(request.Videos) > maxVideos || len(request.Audios) > maxAudios {
		return InvalidModelSelection("参考素材数量超过该腾讯 VOD VS 模型的限制")
	}
	files, hasFrame, err := tencentVODFiles(request, maxSeconds, taskType, config.CapabilityConfig)
	if err != nil {
		return err
	}
	if version == "2.5" && hasFrame && ratio != "adaptive" {
		return InvalidModelSelection("腾讯 VOD VS 2.5 使用首帧或首尾帧时须选择自适应画幅")
	}
	toggle := func(value bool, setting string) string {
		if value {
			return "Enabled"
		}
		if strings.TrimSpace(setting) != "" {
			return "Disabled"
		}
		return ""
	}
	prompt := strings.TrimSpace(request.Prompt)
	if prompt == "" && len(files) == 0 {
		return BadAuthRequest("请填写腾讯 VOD VS 视频提示词或添加参考素材")
	}
	request.Extra["tencentVod"] = tencentVODRequest{SubAppID: config.tencentVODAppID, ModelName: "VS", ModelVersion: version, Prompt: prompt,
		Output: tencentVODOutput{StorageMode: "Temporary", Duration: duration, Resolution: resolution, AspectRatio: ratio,
			AudioGeneration: toggle(request.GenerateAudio, config.VideoGenerateAudio), LogoAdd: toggle(request.Watermark, config.VideoWatermark), Seed: seed},
		Files: files, ExtInfo: extInfo}
	return nil
}

func tencentVODOptions(request *protocol.GenerationRequest, version string) (*int64, string, string, error) {
	const maxSafeSeed = int64(9007199254740991)
	options := request.ProviderOptions[string(model.ChannelInterfaceTencentVODVS)]
	var seed *int64
	if raw, exists := options["seed"]; exists && raw != nil {
		var parsed int64
		hasSeed := true
		switch v := raw.(type) {
		case int:
			parsed = int64(v)
		case int64:
			parsed = v
		case float64:
			if math.IsNaN(v) || math.IsInf(v, 0) || math.Trunc(v) != v || math.Abs(v) > float64(maxSafeSeed) {
				return nil, "", "", BadAuthRequest("腾讯 VOD VS 的随机种子必须是有效整数")
			}
			parsed = int64(v)
		case json.Number:
			n, err := v.Int64()
			if err != nil {
				return nil, "", "", BadAuthRequest("腾讯 VOD VS 的随机种子必须是有效整数")
			}
			parsed = n
		case string:
			trimmed := strings.TrimSpace(v)
			if trimmed == "" {
				hasSeed = false
			} else {
				n, err := strconv.ParseInt(trimmed, 10, 64)
				if err != nil {
					return nil, "", "", BadAuthRequest("腾讯 VOD VS 的随机种子必须是有效整数")
				}
				parsed = n
			}
		default:
			return nil, "", "", BadAuthRequest("腾讯 VOD VS 的随机种子必须是有效整数")
		}
		if hasSeed {
			if parsed < -maxSafeSeed || parsed > maxSafeSeed {
				return nil, "", "", BadAuthRequest("腾讯 VOD VS 的随机种子必须是有效整数")
			}
			seed = &parsed
		}
	}
	var impliedTaskType string
	if isTencentVODEditOperation(request.Operation) {
		impliedTaskType = "edit"
	} else if version == "2.5" && slices.Contains([]string{"reference_to_video", "multi_ref", "audio_to_video"}, request.Operation) {
		impliedTaskType = "reference"
	}
	taskType := ""
	if raw, exists := options["omni_reference_task_type"]; exists && raw != nil {
		text, ok := raw.(string)
		if !ok {
			return nil, "", "", BadAuthRequest("腾讯 VOD VS 的全模态任务类型无效")
		}
		if trimmed := strings.TrimSpace(text); trimmed != "" {
			if !slices.Contains([]string{"auto", "reference", "edit"}, trimmed) {
				return nil, "", "", BadAuthRequest("腾讯 VOD VS 的全模态任务类型仅支持 auto、reference 或 edit")
			}
			if trimmed == "auto" && impliedTaskType != "" {
				trimmed = impliedTaskType
			}
			if (impliedTaskType != "" || trimmed == "edit") && trimmed != impliedTaskType {
				return nil, "", "", InvalidModelSelection("腾讯 VOD VS 任务类型与视频操作不一致")
			}
			taskType = trimmed
		}
	}
	if taskType == "" {
		taskType = impliedTaskType
	}
	if taskType == "edit" && version != "2.5" {
		return nil, "", "", InvalidModelSelection("腾讯 VOD VS 仅 2.5 模型支持视频编辑")
	}
	additional := map[string]any{}
	if taskType != "" {
		additional["omni_reference_task_type"] = taskType
	}
	if raw, exists := options["bitrate_mode"]; exists && raw != nil {
		mode, ok := raw.(string)
		if !ok {
			return nil, "", "", BadAuthRequest("腾讯 VOD VS 的码率模式仅支持 high")
		}
		if trimmed := strings.TrimSpace(mode); trimmed != "" {
			if trimmed != "high" {
				return nil, "", "", BadAuthRequest("腾讯 VOD VS 的码率模式仅支持 high")
			}
			additional["bitrate_mode"] = trimmed
		}
	}
	if raw, exists := options["return_last_frame"]; exists && raw != nil {
		flag, ok := raw.(bool)
		if !ok {
			return nil, "", "", BadAuthRequest("腾讯 VOD VS 的返回尾帧参数必须是布尔值")
		}
		additional["return_last_frame"] = flag
	}
	if len(additional) == 0 {
		return seed, taskType, "", nil
	}
	extInfo, err := tencentVODExtInfo(additional)
	return seed, taskType, extInfo, err
}

func tencentVODExtInfo(additional map[string]any) (string, error) {
	inner, err := json.Marshal(additional)
	if err != nil {
		return "", err
	}
	outer, err := json.Marshal(map[string]string{"AdditionalParameters": string(inner)})
	return string(outer), err
}

func tencentVODFiles(request *protocol.GenerationRequest, maxSeconds int, taskType string, capabilities *ModelCapabilityConfig) ([]tencentVODFile, bool, error) {
	imageRoles := make([]string, len(request.Images))
	for index, image := range request.Images {
		imageRoles[index] = image.Role
	}
	imageUsages, hasFrame, err := tencentVODImageUsages(request.Operation, imageRoles, len(request.Videos), len(request.Audios), taskType == "edit", "", capabilities)
	if err != nil {
		return nil, false, err
	}
	var files []tencentVODFile
	for _, group := range []struct {
		category string
		items    []protocol.MediaReference
	}{{"Image", request.Images}, {"Video", request.Videos}, {"Audio", request.Audios}} {
		var total int64
		for i, item := range group.items {
			usage := "Reference"
			if group.category == "Image" {
				usage = imageUsages[i]
			} else {
				duration, _ := strconv.ParseInt(fmt.Sprint(item.Metadata["durationMs"]), 10, 64)
				if group.category == "Video" && taskType == "edit" {
					if err := validateTencentVODEditSourceDuration(duration); err != nil {
						return nil, false, err
					}
				} else if duration < 2000 || duration > int64(maxSeconds)*1000 {
					return nil, false, InvalidModelSelection("腾讯 VOD 参考视频或音频时长未知或超出范围")
				}
				total += duration
			}
			trimmedURL := strings.TrimSpace(item.URL)
			if (group.category == "Image" || group.category == "Video") && isValidTencentVODAssetURL(trimmedURL) {
				files = append(files, tencentVODFile{Category: group.category, Usage: usage, Type: "Url", URL: trimmedURL})
				continue
			}
			address, err := url.Parse(trimmedURL)
			if err != nil || address.Fragment != "" || outbound.ValidateTencentCOSBucketURL(address) != nil {
				return nil, false, InvalidModelSelection("腾讯 VOD 参考素材须提供可公网访问的 HTTP(S) 链接")
			}
			files = append(files, tencentVODFile{Category: group.category, Usage: usage, Type: "Url", URL: trimmedURL})
		}
		if total > int64(maxSeconds)*1000 {
			return nil, false, InvalidModelSelection("腾讯 VOD 同类参考素材的总时长超限")
		}
	}
	return files, hasFrame, nil
}

// 任务创建时媒体可能只有资源 ID，首尾帧与参考素材的组合无需等到解析出上游 URL 才能校验。
func tencentVODImageUsages(operation string, roles []string, videoCount, audioCount int, editing bool, modelKey string, capabilities *ModelCapabilityConfig) ([]string, bool, error) {
	if editing && videoCount != 1 {
		return nil, false, InvalidModelSelection("视频编辑需要且只能使用一段待编辑视频")
	}
	usages := make([]string, len(roles))
	otherReferences := videoCount + audioCount
	if !editing && capabilities != nil && capabilities.Video != nil && capabilities.Video.References.AllowLastFrameOnly && isSingleVideoEndFrame(operation, roles, otherReferences) {
		return []string{"LastFrame"}, true, nil
	}
	allowMiddleFrames := modelKey == "kling-video-v4" || modelKey == "kling-video-v4-omni"
	first, middle, last, references := 0, 0, 0, otherReferences
	for index, role := range roles {
		if role == "" {
			switch {
			case len(roles) == 1 && (operation == "image_to_video" || (operation == "" && otherReferences == 0)):
				role = "first_frame"
			case len(roles) == 2 && operation == "first_last_frame":
				role = [2]string{"first_frame", "last_frame"}[index]
			}
		}
		switch role {
		case "first_frame":
			usages[index] = "FirstFrame"
			first++
		case "last_frame":
			usages[index] = "LastFrame"
			last++
		case "middle_frame":
			if !allowMiddleFrames {
				return nil, false, InvalidModelSelection("当前腾讯 VOD 模型不支持中间帧")
			}
			usages[index] = "Reference"
			middle++
		case "", "reference_image":
			usages[index] = "Reference"
			references++
		default:
			return nil, false, InvalidModelSelection("不支持的腾讯 VOD 图片参考角色")
		}
	}
	frames := first+middle+last > 0
	switch {
	case editing && frames:
		return nil, false, InvalidModelSelection("视频编辑不能使用首尾帧，请移除首尾帧设置")
	case first > 1 || last > 1:
		return nil, false, InvalidModelSelection("首帧和尾帧各只能指定一张图片")
	case (last > 0 || middle > 0) && first == 0:
		return nil, false, InvalidModelSelection("已指定中间帧或尾帧，请先添加首帧图片")
	case frames && references > 0:
		return nil, false, InvalidModelSelection("首尾帧不能与普通参考素材混用，请移除多余参考或切换到全能参考")
	}
	switch operation {
	case "", "inpaint", "replace_element", "camera_motion", "style_transfer":
	case "text_to_video":
		if len(roles)+otherReferences > 0 {
			return nil, false, InvalidModelSelection("文生视频不能使用参考素材，请移除素材或切换生成模式")
		}
	case "image_to_video":
		// 乐见的画布共用图生视频操作；以显式尾帧角色区分首尾帧。
		if first != 1 {
			return nil, false, InvalidModelSelection("图生视频需要一张首帧图片，多张普通参考图请使用全能参考")
		}
	case "first_last_frame":
		if first != 1 || last != 1 {
			return nil, false, InvalidModelSelection("首尾帧模式需要分别指定首帧和尾帧图片")
		}
	case "reference_to_video", "multi_ref", "audio_to_video":
		if frames || references == 0 {
			return nil, false, InvalidModelSelection("参考生成需要至少一项普通参考素材，请添加素材或取消首尾帧设置")
		}
	default:
		return nil, false, InvalidModelSelection("该视频操作不在腾讯 VOD VS 直连支持范围内")
	}
	return usages, frames, nil
}

func isTencentVODProtocol(id string) bool {
	return id == string(model.ChannelInterfaceTencentVODVS) || id == tencentVODImageProtocol
}
