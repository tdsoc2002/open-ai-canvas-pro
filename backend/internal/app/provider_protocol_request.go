// 声明式协议插件的请求组装：请求体（JSON/表单/二进制）、媒体引用与 URL。

package app

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

func protocolRequestFromInput(input canvasGenerationInput) protocol.GenerationRequest {
	resolution := strings.TrimSpace(input.Config.VQuality)
	if input.Mode == "image" {
		resolution = strings.TrimSpace(input.Config.ImageResolution)
	}
	if input.Mode == "video" {
		if declared := videoResolutionNameRequest(input.VideoCapability, resolution); declared != "" {
			resolution = declared
		}
	}
	aspectRatio := input.Config.Size
	if input.Mode == "image" && strings.TrimSpace(input.Config.InterfaceType) == string(model.ChannelInterfaceOpenAIImage) {
		aspectRatio = normalizePixelSize(aspectRatio)
	}
	images := protocolImageReferences(input)
	interfaceType := strings.TrimSpace(input.Config.InterfaceType)
	tencentVODVersion, _ := tencentVODModelVersion(input.Config.Model)
	if input.Mode == "video" && (interfaceType == string(model.ChannelInterfaceVolcengineArkSeedance25) ||
		(interfaceType == string(model.ChannelInterfaceTencentVODVS) && tencentVODVersion == "2.5")) {
		for _, image := range images {
			if image.Role == "first_frame" || image.Role == "last_frame" {
				aspectRatio = "adaptive"
				break
			}
		}
	}
	request := protocol.GenerationRequest{
		ImageParameters: protocolImageParameterValues(input.Config.ImageParameters),
		Capability:      protocol.Capability(input.Mode),
		Model:           input.Config.Model,
		Prompt:          input.Prompt,
		Instructions:    strings.TrimSpace(input.Config.SystemPrompt),
		Images:          images,
		Videos:          protocolMediaReferences(input.ReferenceVideos, "video"),
		Audios:          protocolMediaReferences(input.ReferenceAudios, "audio"),
		AspectRatio:     aspectRatio,
		Resolution:      resolution,
		Quality:         input.Config.Quality,
		GenerateAudio:   parseBool(input.Config.VideoGenerateAudio, false),
		Watermark:       parseBool(input.Config.VideoWatermark, false),
		Operation:       input.videoOperation(),
		// InterfaceType 让声明式插件宿主按协议线格式适配参考素材内容块
		// （如 Anthropic Messages 用 type=image + source，不用 OpenAI image_url）。
		InterfaceType: strings.TrimSpace(input.Config.InterfaceType),
		BaseURL:       strings.TrimSpace(input.Config.BaseURL),
		Extra: map[string]any{
			"videoSeconds":      input.Config.VideoSeconds,
			"audioMode":         input.Config.AudioMode,
			"audioVoice":        input.Config.AudioVoice,
			"audioFormat":       input.Config.AudioFormat,
			"audioSpeed":        input.Config.AudioSpeed,
			"audioInstructions": input.Config.AudioInstructions,
			"audioLanguage":     input.Config.AudioLanguage,
			"audioDialect":      input.Config.AudioDialect,
			"count":             input.Config.Count,
		},
	}
	if input.Mode == "video" && input.Config.InterfaceType == "tack2ai-video" && input.VideoCapability != nil {
		video := input.VideoCapability
		request.Extra["tack2aiVideoOutputSupport"] = map[string]any{"audio": video.GenerateAudio.Supported, "watermark": video.Watermark.Supported}
		if contract := video.Tack2AI; contract != nil {
			mode, roles := tack2aiVideoMode(contract, input)
			request.Extra["tack2aiVideoMode"] = mode
			if len(request.Images) == len(input.ReferenceImages) && len(request.Images) > 0 {
				for index := range request.Images {
					request.Images[index].Role = roles[index]
				}
			}
			if strings.EqualFold(tack2aiVideoRatio(request.Model, mode, firstNonEmpty(input.Config.Size, video.DefaultRatio)), "adaptive") {
				request.Extra["tack2aiVideoRatio"] = "adaptive"
			}
			if fields := contract.OutputParameters; fields != nil {
				request.Extra["tack2aiVideoOutputParameters"] = map[string]any{"audio": fields.Audio, "watermark": fields.Watermark}
			}
			if taskType, present := tack2aiVideoReferenceTaskType(input); present && len(contract.OmniReferenceTaskTypes) > 0 {
				request.Extra["tack2aiOmniReferenceTaskType"] = taskType
			}
		}
	}
	for _, message := range input.TextHistory {
		role := strings.ToLower(strings.TrimSpace(message.Role))
		if role != "user" && role != "assistant" && role != "system" {
			continue
		}
		if content := strings.TrimSpace(message.Content); content != "" {
			request.Messages = append(request.Messages, protocol.Message{Role: role, Content: content})
		}
	}
	request.Inputs = append(request.Inputs, request.Images...)
	request.Inputs = append(request.Inputs, request.Videos...)
	request.Inputs = append(request.Inputs, request.Audios...)
	if input.MaxOutputTokens > 0 {
		request.Extra["max_output_tokens"] = input.MaxOutputTokens
		request.Extra["max_tokens"] = input.MaxOutputTokens
	}
	if duration, err := strconv.Atoi(strings.TrimSpace(input.Config.VideoSeconds)); err == nil && (duration > 0 || duration == -1 && interfaceType == string(model.ChannelInterfaceTencentVODVS) && isTencentVODHappyWan(input.Config.Model)) {
		request.Duration = duration
	}
	if count, err := strconv.Atoi(strings.TrimSpace(input.Config.Count)); err == nil && count > 0 {
		request.ImageCount = count
	}
	request.Output = protocol.OutputOptions{
		Count: request.ImageCount, Duration: request.Duration, AspectRatio: request.AspectRatio,
		Resolution: request.Resolution, Quality: request.Quality, GenerateAudio: request.GenerateAudio,
		Watermark: request.Watermark, Format: input.Config.AudioFormat,
	}
	request.ProviderOptions = make(map[string]map[string]any)
	if configured, ok := input.Metadata["providerOptions"].(map[string]any); ok && input.Config.ImageParameters == nil {
		for namespace, raw := range configured {
			if options, ok := raw.(map[string]any); ok {
				request.ProviderOptions[strings.TrimSpace(namespace)] = options
			}
		}
	}
	if input.Mode == "video" && interfaceType == string(model.ChannelInterfaceVolcengineArkSeedance25) {
		if taskType := videoSourceTaskType(input.videoOperation()); taskType != "" {
			options := maps.Clone(request.ProviderOptions[interfaceType])
			if options == nil {
				options = make(map[string]any)
			}
			if _, exists := options["omni_reference_task_type"]; !exists {
				options["omni_reference_task_type"] = taskType
				request.ProviderOptions[interfaceType] = options
			}
		}
	}
	if request.Extra["tack2aiVideoOutputParameters"] != nil {
		options := request.ProviderOptions["tack2ai-video"]
		if legacy, ok := options["metadata"].(map[string]any); ok {
			metadata := maps.Clone(legacy)
			for _, field := range []string{"generate_audio", "audio", "watermark", "aigc_watermark"} {
				delete(metadata, field)
			}
			options = maps.Clone(options)
			options["metadata"] = metadata
			request.ProviderOptions["tack2ai-video"] = options
		}
	}
	if input.Mode == "audio" && isTack2AIAudioProtocol(input.Config.InterfaceType) && input.Config.CapabilityConfig != nil && input.Config.CapabilityConfig.Audio != nil {
		// 管理员声明的能力经过准入，不能再由任务的任意扩展覆盖。
		delete(request.ProviderOptions, input.Config.InterfaceType)
		request.Extra["audioReferenceEncoding"] = input.Config.CapabilityConfig.Audio.ReferenceEncoding
	}
	if input.Mode == "image" && input.Config.InterfaceType == string(model.ChannelInterfaceGrokImage) {
		options := make(map[string]any)
		for name, value := range request.ProviderOptions[input.Config.InterfaceType] {
			options[name] = value
		}
		if responseFormat := grokImageResponseFormat(input.ImageCapability); responseFormat != "" {
			options["response_format"] = responseFormat
		} else {
			delete(options, "response_format")
		}
		if len(options) > 0 {
			request.ProviderOptions[input.Config.InterfaceType] = options
		} else {
			delete(request.ProviderOptions, input.Config.InterfaceType)
		}
	}
	if input.Mode == "image" && input.Config.InterfaceType == string(model.ChannelInterfaceOpenAIImage) {
		options := make(map[string]any)
		for name, value := range request.ProviderOptions[input.Config.InterfaceType] {
			options[name] = value
		}
		if responseFormat := configuredImageResponseFormat(input.ImageCapability); responseFormat != "" {
			options["response_format"] = responseFormat
		} else {
			// A stale providerOptions value must not override the model-level
			// "auto" choice after an administrator changes the setting.
			delete(options, "response_format")
		}
		if len(options) > 0 {
			request.ProviderOptions[input.Config.InterfaceType] = options
		} else {
			delete(request.ProviderOptions, input.Config.InterfaceType)
		}
	}
	return request
}

func protocolImageParameterValues(values map[string]any) map[string]any {
	if values == nil {
		return nil
	}
	result := make(map[string]any, len(values))
	for name, value := range values {
		// These fields are already encoded from the same validated intent. In
		// particular size must retain the route's explicit pixel conversion.
		if name == "size" {
			continue
		}
		result[name] = value
	}
	return result
}

func protocolImageReferences(input canvasGenerationInput) []protocol.MediaReference {
	if input.Mode == "video" {
		return protocolVideoImageReferences(input)
	}
	result := make([]protocol.MediaReference, 0, len(input.ReferenceImages)+1)
	for index, value := range input.ReferenceImages {
		item := protocolMediaReference(value, "image", index)
		item.Role = "reference_image"
		if input.Mode == "image" {
			item.Role = "edit_source"
		}
		if item.URL != "" || item.DataURL != "" || input.Config.InterfaceType == tencentVODImageProtocol {
			result = append(result, item)
		}
	}
	if input.Mask != nil {
		mask := protocolMediaReference(*input.Mask, "image", len(result))
		mask.Role = "mask"
		if mask.URL != "" || mask.DataURL != "" || input.Config.InterfaceType == tencentVODImageProtocol {
			result = append(result, mask)
		}
	}
	return result
}

func protocolVideoImageReferences(input canvasGenerationInput) []protocol.MediaReference {
	result := make([]protocol.MediaReference, 0, len(input.ReferenceImages))
	roles := protocolVideoImageRoles(input)
	for index, value := range input.ReferenceImages {
		item := protocolMediaReference(value, "image", index)
		item.Role = roles[index]
		if item.URL != "" || item.DataURL != "" {
			result = append(result, item)
		}
	}
	if input.Config.InterfaceType == string(model.ChannelInterfaceTencentVODVS) && input.VideoCapability != nil && input.VideoCapability.References.MiddleFrames {
		middleIDs := stringSlice(input.Metadata["videoMiddleFrameNodeIds"])
		frameOrder := map[string]int{metadataString(input.Metadata, "videoStartFrameNodeId"): 0}
		for index, id := range middleIDs {
			frameOrder[id] = index + 1
		}
		frameOrder[metadataString(input.Metadata, "videoEndFrameNodeId")] = len(middleIDs) + 1
		delete(frameOrder, "")
		if len(middleIDs) > 0 {
			sort.SliceStable(result, func(i, j int) bool { return frameOrder[result[i].ID] < frameOrder[result[j].ID] })
			for index := range result {
				result[index].Order = index
			}
		}
	}
	return result
}

func protocolVideoImageRoles(input canvasGenerationInput) []string {
	fallbackRole := ""
	if metadataString(input.Metadata, "videoStartFrameNodeId") != "" || metadataString(input.Metadata, "videoEndFrameNodeId") != "" {
		fallbackRole = "reference_image"
	} else if len(input.ReferenceImages) == 1 && input.videoOperation() == "image_to_video" {
		fallbackRole = "first_frame"
	}
	roles := make([]string, len(input.ReferenceImages))
	for index, image := range input.ReferenceImages {
		roles[index] = protocolReferenceRole(image.Role, "image", videoImageRoleOrDefault(input, image, fallbackRole))
	}
	if input.videoOperation() == "first_last_frame" && len(roles) == 2 {
		roles[0] = firstNonEmpty(roles[0], "first_frame")
		roles[1] = firstNonEmpty(roles[1], "last_frame")
	}
	return roles
}

func protocolMediaReferences(values []providerMedia, kind string) []protocol.MediaReference {
	result := make([]protocol.MediaReference, 0, len(values))
	for index, value := range values {
		item := protocolMediaReference(value, kind, index)
		item.Role = protocolReferenceRole(value.Role, kind, "reference_"+kind)
		if item.URL != "" || item.DataURL != "" {
			result = append(result, item)
		}
	}
	return result
}

func protocolReferenceRole(role, kind, inferred string) string {
	if role == "reference" {
		return firstNonEmpty(inferred, "reference_"+kind)
	}
	return firstNonEmpty(role, inferred)
}

func protocolMediaReference(value providerMedia, kind string, order int) protocol.MediaReference {
	return protocol.MediaReference{
		ID: strings.TrimSpace(value.ID), URL: strings.TrimSpace(value.URL), DataURL: strings.TrimSpace(value.DataURL),
		Kind: kind, MIMEType: firstNonEmpty(strings.TrimSpace(value.MimeType), strings.TrimSpace(value.Type)), Name: strings.TrimSpace(value.Name), Order: order,
		Metadata: map[string]any{"bytes": value.Bytes, "width": value.Width, "height": value.Height, "durationMs": value.DurationMs, "storageKey": strings.TrimSpace(value.StorageKey)},
	}
}

func executeProtocolRequest(ctx context.Context, config providerConfig, spec protocol.RequestSpec) ([]byte, error) {
	data, _, err := executeProtocolBinaryRequest(ctx, config, spec)
	return data, err
}

// executeProtocolBinaryRequest 是声明式插件与宿主网络能力之间的边界。manifest 只能声明
// method/path/body/auth；最终 URL 校验、凭证注入、SSRF、超时、大小限制和审计仍由宿主统一执行，
// 插件不能通过自定义请求规格绕过这些安全约束。
func executeProtocolBinaryRequest(ctx context.Context, config providerConfig, spec protocol.RequestSpec) ([]byte, string, error) {
	return executeProtocolBinaryRequestWithConsumer(ctx, config, spec, nil)
}

func executeProtocolBinaryRequestWithConsumer(ctx context.Context, config providerConfig, spec protocol.RequestSpec, consume func(string, []byte)) ([]byte, string, error) {
	req, err := newProtocolHTTPRequest(ctx, config, spec)
	if err != nil {
		return nil, "", err
	}
	if consume != nil {
		req.Header.Set("Accept", "text/event-stream")
		return doBinaryWithConsumer(req, consume)
	}
	return doBinary(req)
}

func newProtocolHTTPRequest(ctx context.Context, config providerConfig, spec protocol.RequestSpec) (*http.Request, error) {
	if err := spec.Validate(); err != nil {
		return nil, err
	}
	method := strings.ToUpper(strings.TrimSpace(spec.Method))
	body, contentType, err := protocolRequestBody(ctx, config, spec)
	if err != nil {
		return nil, err
	}
	requestURL, err := protocolRequestURL(config.BaseURL, spec)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, requestURL, body)
	if err != nil {
		return nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for name, value := range spec.Headers {
		req.Header.Set(name, value)
	}
	ApplyOutboundHeaders(req, config.Headers)
	if err := applyProtocolAuth(req, config, spec.Auth); err != nil {
		return nil, err
	}
	return req, nil
}

func protocolRequestBody(ctx context.Context, config providerConfig, spec protocol.RequestSpec) (io.Reader, string, error) {
	contentType := strings.ToLower(strings.TrimSpace(strings.Split(spec.ContentType, ";")[0]))
	if spec.Body == nil && len(spec.Files) == 0 {
		return nil, "", nil
	}
	switch contentType {
	case "", "application/json":
		data, err := json.Marshal(spec.Body)
		if err != nil {
			return nil, "", err
		}
		return bytes.NewReader(data), "application/json", nil
	case "application/x-www-form-urlencoded":
		values := url.Values{}
		for key, value := range protocolBodyObject(spec.Body) {
			for _, item := range protocolFormValues(value) {
				values.Add(key, item)
			}
		}
		return strings.NewReader(values.Encode()), contentType, nil
	case "multipart/form-data":
		body := &providerMultipart{ctx: ctx}
		writer := multipart.NewWriter(body)
		keys := make([]string, 0)
		for key := range protocolBodyObject(spec.Body) {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			for _, item := range protocolFormValues(protocolBodyObject(spec.Body)[key]) {
				if err := writer.WriteField(key, item); err != nil {
					_ = writer.Close()
					return nil, "", err
				}
			}
		}
		for _, file := range spec.Files {
			resource := body.source(file.Reference.DataURL)
			detectedMIME := file.Reference.MIMEType
			var data []byte
			if resource == nil {
				var err error
				// 外部参考链接属于请求输入，不能将生成结果的暂存引用作为文件内容发送。
				inputCtx := context.WithValue(ctx, providerMediaKey{}, (*providerMediaFiles)(nil))
				data, detectedMIME, err = protocolMediaBytes(inputCtx, config, file.Reference)
				if err != nil {
					_ = writer.Close()
					return nil, "", fmt.Errorf("读取 multipart 文件 %s 失败：%w", file.Name, err)
				}
			}
			filename := safeProtocolFilename(file.Filename)
			mimeType := strings.TrimSpace(file.MIMEType)
			if mimeType == "" {
				mimeType = detectedMIME
			}
			header := make(textproto.MIMEHeader)
			header.Set("Content-Disposition", fmt.Sprintf(`form-data; name=%q; filename=%q`, file.Name, filename))
			header.Set("Content-Type", defaultString(mimeType, "application/octet-stream"))
			part, err := writer.CreatePart(header)
			if err != nil {
				_ = writer.Close()
				return nil, "", err
			}
			if resource != nil {
				body.add(resource)
				continue
			}
			if _, err := part.Write(data); err != nil {
				_ = writer.Close()
				return nil, "", err
			}
		}
		if err := writer.Close(); err != nil {
			return nil, "", err
		}
		return body.body(), writer.FormDataContentType(), nil
	case "application/octet-stream":
		switch value := spec.Body.(type) {
		case []byte:
			return bytes.NewReader(value), contentType, nil
		case string:
			if strings.HasPrefix(value, "data:") {
				mimeType, data, err := decodeProviderDataURL(value)
				if err != nil {
					return nil, "", err
				}
				return bytes.NewReader(data), defaultString(mimeType, contentType), nil
			}
			return strings.NewReader(value), contentType, nil
		default:
			return nil, "", fmt.Errorf("二进制协议请求体必须是字节或字符串")
		}
	default:
		return nil, "", fmt.Errorf("声明式协议暂不支持 %s 请求体", spec.ContentType)
	}
}

func protocolBodyObject(value any) map[string]any {
	result, _ := value.(map[string]any)
	return result
}

func protocolFormValues(value any) []string {
	switch typed := value.(type) {
	case nil:
		return nil
	case []any:
		result := make([]string, 0, len(typed))
		for _, item := range typed {
			result = append(result, protocolFormValues(item)...)
		}
		return result
	case string:
		return []string{typed}
	case bool:
		return []string{strconv.FormatBool(typed)}
	case float64:
		return []string{strconv.FormatFloat(typed, 'f', -1, 64)}
	case int:
		return []string{strconv.Itoa(typed)}
	default:
		data, err := json.Marshal(typed)
		if err != nil {
			return nil
		}
		return []string{string(data)}
	}
}

func safeProtocolFilename(value string) string {
	value = strings.TrimSpace(value)
	if index := strings.LastIndexAny(value, `/\\`); index >= 0 {
		value = value[index+1:]
	}
	value = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == '"' {
			return -1
		}
		return r
	}, value)
	if value == "" {
		return "upload.bin"
	}
	return value
}
