package app

import (
	"fmt"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

const tencentVODHappyWanPrimeModel = "happywan-1.0-prime"
const tencentVODHappyWanMaxDuration = 45
const tencentVODKling45Model = "kling-video-v4.5-preview"

func isTencentVODKling4ReferenceModel(key string) bool {
	switch strings.ToLower(strings.TrimSpace(key)) {
	case "kling-video-v4-omni", "kling-video-v4-flash":
		return true
	}
	return false
}

func isTencentVODHappyWan(key string) bool {
	key = strings.ToLower(strings.TrimSpace(key))
	return key == "happywan-1.0" || key == tencentVODHappyWanPrimeModel
}

func tencentVODWanReferenceLimit(configured *int) *int {
	if configured != nil && *configured > 0 && *configured < 15 {
		return configured
	}
	return ptr(15)
}

func tencentVODAdditionalVideoModel(key string) (name, version string) {
	switch strings.ToLower(strings.TrimSpace(key)) {
	case "happywan-1.0":
		return "Happywan", "1.0"
	case tencentVODHappyWanPrimeModel:
		return "Happywan", "1.0-prime"
	case "wan3.0-video":
		return "Wan", "3.0"
	case "wan3.0-video-prime":
		return "Wan", "3.0-prime"
	case "kling-video-v4":
		return "Kling", "4.0"
	case "kling-video-v4-omni":
		return "Kling", "4.0-Omni"
	case "kling-video-v4-flash":
		return "Kling", "4.0-Flash"
	case tencentVODKling45Model:
		return "Kling", "4.5-preview"
	case "magi-2":
		return "MAGI", "2.0"
	case "kling-video-v3-turbo":
		return "Kling", "3.0-turbo"
	case "vidu-q3-pro":
		return "Vidu", "q3-pro"
	case "vidu-q3-turbo":
		return "Vidu", "q3-turbo"
	case "hailuo-h3":
		return "Hailuo", "H3"
	case "hailuo-h3-max":
		return "Hailuo", "H3-Max"
	case "hailuo-h3-highspeed":
		return "Hailuo", "H3-Highspeed"
	case "hailuo-h3-lite":
		return "Hailuo", "H3-Lite"
	default:
		return "", ""
	}
}

func prepareTencentVODAdditionalVideoRequest(config *providerConfig, request *protocol.GenerationRequest, name, version string) error {
	profile := officialVideoPreset(string(model.ChannelInterfaceTencentVODVS), request.Model)
	resolution := strings.ToUpper(firstNonEmpty(request.Resolution, profile.DefaultResolution))
	prompt := strings.TrimSpace(request.Prompt)
	if prompt == "" {
		return InvalidModelSelection("请填写腾讯 VOD 视频提示词")
	}
	operation := firstNonEmpty(request.Operation, profile.DefaultOperation)
	if !containsCapabilityString(profile.Operations, operation) {
		return InvalidModelSelection("当前腾讯 VOD 模型不支持所选视频操作")
	}
	if !videoDurationAllowed(profile.Duration, request.Duration) {
		return InvalidModelSelection(fmt.Sprintf("当前腾讯 VOD 模型仅支持 %d–%d 秒", profile.Duration.Min, profile.Duration.Max))
	}
	if !containsCapabilityString(profile.Resolutions, resolution) {
		return InvalidModelSelection("当前腾讯 VOD 模型不支持所选分辨率")
	}
	// 国内站 Wan 3.0 两个版本都拒绝国际站预设中的 adaptive。
	if config.BaseURL == tencentVODBaseURL && name == "Wan" && (version == "3.0" || version == "3.0-prime") {
		profile.Ratios = []string{"16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}
		profile.DefaultRatio = "16:9"
	}
	ratio := firstNonEmpty(request.AspectRatio, profile.DefaultRatio)
	if !containsCapabilityString(profile.Ratios, ratio) {
		return InvalidModelSelection("当前腾讯 VOD 模型不支持所选画幅")
	}
	if len(request.Images) > profile.References.MaxImages || len(request.Videos) > profile.References.MaxVideos || len(request.Audios) > profile.References.MaxAudios {
		return InvalidModelSelection("参考素材数量超过当前腾讯 VOD 模型的限制")
	}
	roles := make([]string, len(request.Images))
	for index, image := range request.Images {
		if version == "4.0-Flash" && image.Role == "last_frame" {
			return InvalidModelSelection("Kling 4.0 Flash 图生视频仅支持首帧")
		}
		roles[index] = image.Role
	}
	editing := isTencentVODEditOperation(operation)
	usages, hasFrame, err := tencentVODImageUsages(operation, roles, len(request.Videos), len(request.Audios), editing, strings.ToLower(strings.TrimSpace(request.Model)), config.CapabilityConfig)
	if err != nil {
		return err
	}
	var files []tencentVODFile
	for _, group := range []struct {
		category string
		items    []protocol.MediaReference
	}{{"Image", request.Images}, {"Video", request.Videos}, {"Audio", request.Audios}} {
		for index, item := range group.items {
			address, err := ValidateOutboundURL(strings.TrimSpace(item.URL))
			if err != nil || address.Fragment != "" {
				return InvalidModelSelection("腾讯 VOD 参考素材须提供可公网访问的 HTTP(S) 链接")
			}
			file := tencentVODFile{Category: group.category, Usage: "Reference", Type: "Url", URL: address.String()}
			if group.category == "Image" {
				file.Usage = usages[index]
				if roles[index] == "middle_frame" {
					file.ReferenceType = "middle_image"
				} else if isTencentVODKling4ReferenceModel(request.Model) && file.Usage == "Reference" {
					file.ReferenceType = "refer_image"
				}
			} else if group.category == "Video" && isTencentVODKling4ReferenceModel(request.Model) {
				file.ReferenceType = "feature_video"
				if editing {
					file.ReferenceType = "base_video"
				}
			}
			files = append(files, file)
		}
	}
	output := tencentVODOutput{StorageMode: "Temporary", Resolution: resolution}
	// 原片编辑跟随输入视频，计费用的整秒估值不作为生成时长传给可灵。
	if !editing {
		output.Duration, output.AspectRatio = request.Duration, ratio
		if hasFrame && ((name == "Kling" && version == "4.5-preview") || name == "Hailuo") {
			output.AspectRatio = ""
		}
	}
	if profile.GenerateAudio.Supported {
		output.AudioGeneration = "Disabled"
		if request.GenerateAudio {
			output.AudioGeneration = "Enabled"
		}
	}
	if name == "Happywan" && config.BaseURL == tencentVODBaseURL {
		name = "HappyWan"
	}
	request.Extra["tencentVod"] = tencentVODRequest{
		SubAppID: config.tencentVODAppID, ModelName: name, ModelVersion: version,
		Prompt: prompt, Output: output, Files: files,
	}
	return nil
}
