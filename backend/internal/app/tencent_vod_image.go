package app

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"yingce/backend/internal/protocol"
)

const tencentVODImageProtocol = "tencent-vod-og"
const tencentVODBanana3Model = "gemini-nano-banana-3"
const tencentVODImageMaxInlineBytes = 7_000_000

var tencentVODBanana3Ratios = []string{"1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"}
var tencentVODBanana3Resolutions = []string{"1K", "2K", "4K", "8K"}

func tencentVODBanana3ImageParameters() []protocol.ImageParameter {
	return []protocol.ImageParameter{
		{Name: "thinkingLevel", Label: "思考深度", Type: "string", Values: []any{"minimal", "medium", "high"}, Default: "medium"},
		{Name: "background", Label: "背景", Type: "string", Values: []any{"auto", "opaque", "transparent"}, Default: "auto"},
		{Name: "outputFormat", Label: "输出格式", Type: "string", Values: []any{"auto", "png", "jpeg", "webp"}, Default: "auto"},
	}
}

func isTencentVODBanana3(model string) bool {
	return strings.EqualFold(strings.TrimSpace(model), tencentVODBanana3Model)
}

func tencentVODImageFamily(model string) string {
	switch strings.ToLower(strings.TrimSpace(model)) {
	case "gpt-image-2", "tencent-image-2":
		return "image2"
	case "gpt-image-2.5-flare", "tencent-image-flare":
		return "image2.5_flare"
	case "gpt-image-2.5-sunburst", "tencent-image-sunburst":
		return "image2.5_sunburst"
	default:
		return ""
	}
}

func tencentVODImageVersion(model, quality string) (string, error) {
	family := tencentVODImageFamily(model)
	if family == "" {
		return "", InvalidModelSelection("腾讯 VOD OG 仅支持 GPT Image 2、2.5 Flare 和 2.5 Sunburst")
	}
	quality = strings.ToLower(strings.TrimSpace(quality))
	if quality == "" || quality == "auto" || quality == "standard" {
		quality = "medium"
	}
	allowed := []string{"low", "medium", "high"}
	if family != "image2" {
		allowed = append(allowed, "xhigh", "max")
	}
	if !slices.Contains(allowed, quality) {
		return "", InvalidModelSelection("当前腾讯 VOD 图片模型不支持该质量档")
	}
	return family + "_" + quality, nil
}

func tencentVODImageSize(raw string) (int, int, string, error) {
	w, h, ok := strings.Cut(strings.NewReplacer("×", "x", ",", "x").Replace(strings.ToLower(strings.TrimSpace(raw))), "x")
	width, wErr := strconv.Atoi(w)
	height, hErr := strconv.Atoi(h)
	if !ok || wErr != nil || hErr != nil || width < 1 || height < 1 || width > 3840 || height > 3840 ||
		width%16 != 0 || height%16 != 0 || width > 3*height || height > 3*width || width*height < 655_360 || width*height > 8_294_400 {
		return 0, 0, "", InvalidModelSelection("腾讯 VOD OG 尺寸须符合 16 像素对齐、3:1 和像素数限制")
	}
	switch pixels := width * height; {
	case pixels > 4_194_304:
		return width, height, "4K", nil
	case pixels > 1_048_576:
		return width, height, "2K", nil
	default:
		return width, height, "1K", nil
	}
}

func prepareTencentVODImageRequest(config *providerConfig, request *protocol.GenerationRequest, profile *ImageCapabilityConfig) error {
	if err := setTencentVODRequestScope(config, request); err != nil {
		return err
	}
	if isTencentVODBanana3(request.Model) {
		return prepareTencentVODBanana3Request(config, request)
	}
	version, err := tencentVODImageVersion(request.Model, request.Quality)
	if err != nil {
		return err
	}
	if request.ImageCount > 1 || len(request.Images) > 8 {
		return InvalidModelSelection("腾讯 VOD OG 当前每个任务仅生成一张图片，参考图含蒙版最多 8 张")
	}
	// The host's fixed-request image billing reserves one image per task.
	output := map[string]any{"StorageMode": "Temporary", "OutputImageCount": 1}
	additional := map[string]string{}
	size := strings.TrimSpace(request.AspectRatio)
	if profile != nil && strings.Contains(size, ":") {
		tier := imagePresetSelectionTier(profile, request.Resolution)
		if preset, ok := declaredImageSizePreset(activeImageSizePresets(profile), size, tier, imagePresetDefaultTier(profile)); ok {
			size = preset.Size
		}
	}
	if size == "" || strings.EqualFold(size, "auto") {
		switch strings.ToUpper(strings.TrimSpace(request.Resolution)) {
		case "", "AUTO", "1K":
			size = "1024x1024"
		case "2K":
			size = "2048x2048"
		case "4K":
			size = "2880x2880"
		}
	}
	w, h, tier, err := tencentVODImageSize(size)
	if err != nil {
		return err
	}
	pricedTier := tencentVODImagePriceTier(w, h)
	if expected := strings.ToUpper(strings.TrimSpace(request.Resolution)); pricedTier == "" || (expected != "" && expected != "AUTO" && expected != pricedTier) {
		return InvalidModelSelection("腾讯 VOD OG 实际尺寸与计价分辨率不一致")
	}
	additional["size"] = fmt.Sprintf("%dx%d", w, h)
	output["Resolution"] = tier
	for _, ratio := range [][2]int{{1, 1}, {3, 2}, {2, 3}, {4, 3}, {3, 4}, {16, 9}, {9, 16}} {
		if w*ratio[1] == h*ratio[0] {
			output["AspectRatio"] = fmt.Sprintf("%d:%d", ratio[0], ratio[1])
			break
		}
	}
	if config.TransparentBackground == "true" {
		additional["background"] = "transparent"
	}
	output["OutputFormat"] = "png"
	files, err := tencentVODImageFiles(request.Images, true)
	if err != nil {
		return err
	}
	prompt := strings.TrimSpace(request.Prompt)
	if prompt == "" && len(files) == 0 {
		return BadAuthRequest("请填写图片提示词或添加参考图片")
	}
	params, _ := json.Marshal(additional)
	ext, _ := json.Marshal(map[string]string{"AdditionalParameters": string(params)})
	body := map[string]any{
		"SubAppId": config.tencentVODAppID, "ModelName": "OG", "ModelVersion": version,
		"Prompt": prompt, "OutputConfig": output, "ExtInfo": string(ext),
	}
	if len(files) > 0 {
		body["FileInfos"] = files
	}
	// 这些字段已由腾讯宿主按模型合同校验并编码进原生请求，不交给通用模板重复映射。
	for name := range request.ImageParameters {
		switch name {
		case "size", "imageResolution", "quality", "count", "transparentBackground":
		default:
			return InvalidModelSelection(fmt.Sprintf("腾讯 VOD OG 不支持图片参数 %s", name))
		}
	}
	request.ImageParameters = nil
	request.Extra["tencentVod"] = body
	return nil
}

func prepareTencentVODBanana3Request(config *providerConfig, request *protocol.GenerationRequest) error {
	if request.ImageCount > 1 || len(request.Images) > 14 {
		return InvalidModelSelection("腾讯 VOD Nano Banana 3 每个任务仅生成一张图片，最多使用 14 张参考图")
	}
	resolution := strings.ToUpper(firstNonEmpty(request.Resolution, "1K"))
	if !slices.Contains(tencentVODBanana3Resolutions, resolution) {
		return InvalidModelSelection("腾讯 VOD Nano Banana 3 仅支持 1K、2K、4K 和 8K")
	}
	output := map[string]any{"StorageMode": "Temporary", "OutputImageCount": 1, "Resolution": resolution}
	if ratio := strings.TrimSpace(request.AspectRatio); ratio != "" && ratio != "auto" {
		if !slices.Contains(tencentVODBanana3Ratios, ratio) {
			return InvalidModelSelection("腾讯 VOD Nano Banana 3 不支持所选画幅")
		}
		output["AspectRatio"] = ratio
	}
	prompt := strings.TrimSpace(request.Prompt)
	if len(prompt) > 5*1024*1024 || (prompt == "" && len(request.Images) == 0) {
		return InvalidModelSelection("请填写不超过 5 MiB 的图片提示词或添加参考图")
	}
	body := map[string]any{
		"SubAppId": config.tencentVODAppID, "ModelName": "GG", "ModelVersion": "4.0",
		"OutputConfig": output,
	}
	if prompt != "" {
		body["Prompt"] = prompt
	}
	files, err := tencentVODImageFiles(request.Images, false)
	if err != nil {
		return err
	}
	if len(files) > 0 {
		body["FileInfos"] = files
	}
	additional := map[string]string{}
	parameters := request.ImageParameters
	background, _ := parameters["background"].(string)
	format, _ := parameters["outputFormat"].(string)
	if background == "transparent" || ((background == "" || background == "auto") && config.TransparentBackground == "true") {
		if format != "" && format != "auto" && format != "png" {
			return InvalidModelSelection("腾讯 VOD 透明背景须使用 PNG")
		}
		background, format = "transparent", "png"
	}
	if background != "" && background != "auto" {
		if !slices.Contains([]string{"opaque", "transparent"}, background) {
			return InvalidModelSelection("腾讯 VOD Nano Banana 3 背景参数无效")
		}
		additional["background"] = background
	}
	if format != "" && format != "auto" {
		if !slices.Contains([]string{"png", "jpeg", "webp"}, format) {
			return InvalidModelSelection("腾讯 VOD Nano Banana 3 输出格式仅支持 PNG、JPEG 和 WebP")
		}
		output["OutputFormat"] = format
	}
	thinking, present := parameters["thinkingLevel"]
	if !present {
		thinking, present = request.ProviderOptions[tencentVODImageProtocol]["thinkingLevel"]
	}
	if present {
		level, _ := thinking.(string)
		if !slices.Contains([]string{"minimal", "medium", "high"}, level) {
			return InvalidModelSelection("腾讯 VOD Nano Banana 3 思考档位仅支持 minimal、medium 或 high")
		}
		additional["thinkingLevel"] = level
	}
	if len(additional) > 0 {
		params, _ := json.Marshal(additional)
		ext, _ := json.Marshal(map[string]string{"AdditionalParameters": string(params)})
		body["ExtInfo"] = string(ext)
	}
	request.ImageParameters = nil
	request.Extra["tencentVod"] = body
	return nil
}

// The source catalog's integer pixel presets define the sale tier. The VOD
// Resolution field above instead uses Tencent's native area boundaries.
var tencentVODImagePriceSizes = map[string][]string{
	"1K": {"1024x1024", "1536x864", "864x1536", "1536x1024", "1024x1536", "1024x768", "768x1024", "1280x1024", "1024x1280", "1568x672", "672x1568", "1536x768", "768x1536", "1536x512", "512x1536"},
	"2K": {"2048x2048", "2048x1152", "1152x2048", "2304x1536", "1536x2304", "2048x1536", "1536x2048", "2240x1792", "1792x2240", "3136x1344", "1344x3136", "2560x1280", "1280x2560", "3072x1024", "1024x3072"},
	"4K": {"2880x2880", "3840x2160", "2160x3840", "3456x2304", "2304x3456", "3264x2448", "2448x3264", "3200x2560", "2560x3200", "3808x1632", "1632x3808", "3840x1920", "1920x3840", "3840x1280", "1280x3840"},
}

func tencentVODImagePriceTier(width, height int) string {
	size := fmt.Sprintf("%dx%d", width, height)
	for tier, sizes := range tencentVODImagePriceSizes {
		if slices.Contains(sizes, size) {
			return tier
		}
	}
	return ""
}

func tencentVODImageFiles(images []protocol.MediaReference, allowMask bool) ([]map[string]string, error) {
	files := make([]map[string]string, 0, len(images))
	inlineBytes, masks := 0, 0
	for _, item := range images {
		isMask := item.Role == "mask"
		if isMask && !allowMask {
			return nil, InvalidModelSelection("腾讯 VOD Nano Banana 3 使用提示词和参考图进行局部编辑")
		}
		file, size, err := tencentVODImageFile(item)
		if err != nil {
			return nil, err
		}
		inlineBytes += size
		if inlineBytes > tencentVODImageMaxInlineBytes {
			return nil, InvalidModelSelection("腾讯 VOD 内嵌参考图和蒙版合计不能超过 7 MB，请减小图片大小或使用公网素材链接")
		}
		if isMask {
			masks++
			file["ReferenceType"] = "mask"
		}
		files = append(files, file)
	}
	if masks > 1 || (masks == 1 && len(files) == 1) {
		return nil, InvalidModelSelection("腾讯 VOD OG 蒙版编辑必须提供源图片和一张蒙版")
	}
	return files, nil
}

func tencentVODImageFile(item protocol.MediaReference) (map[string]string, int, error) {
	if address := strings.TrimSpace(item.URL); address != "" {
		parsed, err := ValidateOutboundURL(address)
		if err == nil && parsed.Fragment == "" {
			return map[string]string{"Type": "Url", "Url": parsed.String()}, 0, nil
		}
		return nil, 0, InvalidModelSelection("腾讯 VOD 参考素材须为可公网访问的图片链接")
	}
	prefix, data, ok := strings.Cut(item.DataURL, ",")
	if ok && slices.Contains([]string{"data:image/png;base64", "data:image/jpeg;base64", "data:image/webp;base64"}, strings.ToLower(prefix)) &&
		data != "" && len(data) <= base64.StdEncoding.EncodedLen(tencentVODImageMaxInlineBytes) {
		decoded, err := base64.StdEncoding.DecodeString(data)
		if err == nil {
			return map[string]string{"Type": "Base64", "Base64": data}, len(decoded), nil
		}
	}
	return nil, 0, InvalidModelSelection("腾讯 VOD 内嵌图片须为不超过 7 MB 的 PNG、JPEG 或 WebP")
}
