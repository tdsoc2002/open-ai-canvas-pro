package app

import (
	"encoding/json"
	"errors"
	"log"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"yingce/backend/internal/model"
)

// 这组函数与前端 web/src/lib/generation-error.ts 的 generationErrorMessage 保持同一套分类，
// 让画布节点和 Agent 对同一个失败说同一句话：审核、存储、网络、HTTP 状态分别归类，
// 其余可读的供应商原因原样保留，而不是统一成"生成失败"。

const (
	taskErrorModerationMessage = "内容审核未通过，本次平台积分未扣除或已退还。请修改提示词后重新生成。"
	taskErrorDefaultMessage    = "生成失败，请稍后重试。"
	taskErrorNetworkMessage    = "网络异常。"
	// 上游已返回 5xx：链路是通的，故障在模型服务一侧，不能说成网络异常。
	taskErrorUnavailableMessage   = "模型服务暂时不可用，请稍后再试。"
	taskErrorModelServiceMessage  = "模型服务处理失败，请稍后重试或换用其他模型。"
	taskErrorConfigUpdatedMessage = "模型配置已更新，请重新生成。"
	taskErrorModelDisabledMessage = "当前模型暂不可用，请换用其他模型后再试。"
	taskErrorEmptyResultMessage   = "模型未返回生成结果，请稍后重试。"
	taskErrorResultFetchMessage   = "生成结果获取失败，请稍后重试。"
)

var (
	taskErrorInternalWrapper       = regexp.MustCompile(`(?i)^(?:声明式协议任务失败|异步音频生成失败)(?:（任务\s*[^）]+）)?[:：]\s*`)
	taskErrorGenericFailureState   = regexp.MustCompile(`(?i)^(?:上游返回失败状态|failed|error|unknown(?:[_\s]+error)?)$`)
	taskErrorConfigUpdatedPattern  = regexp.MustCompile(`(?i)(?:已锁定发行包.*不可用|请为协议\s+\S+\s+选择可用的插件发行版本|找不到原(?:图片任务|任务的结果清单)协议|任务原始渠道模型绑定无效|原任务的渠道地址或凭据已更换|原拆层模型未配置专用拆层协议)`)
	taskErrorModelDisabledPattern  = regexp.MustCompile(`(?i)(?:请求协议\s+\S+\s+(?:已停用|的插件或版本冲突)|接口类型\s+\S+\s+(?:未安装|当前不可用)|(?:当前|指定的|系统)模型(?:尚未|未)(?:配置|选择)(?:可用)?请求协议|系统模型的请求协议不可用|请选择有效的模型请求协议|协议运行时未初始化)`)
	taskErrorSecretKeyPattern      = regexp.MustCompile(`(?i)协议(?:缺少|需要先在渠道中配置).*Secret Key`)
	taskErrorEmptyResultPattern    = regexp.MustCompile(`(?i)(?:声明式协议已完成但没有返回(?:结果|媒体地址)|声明式协议结果清单没有返回媒体地址|声明式协议结果下载返回空内容|声明式协议媒体结果地址为空|声明式\s*Agent\s*接口没有返回内容|任务成功但(?:没有|未)返回视频\s*URL|后端任务没有返回(?:图片|视频))`)
	taskErrorResultFetchPattern    = regexp.MustCompile(`(?i)(?:解析声明式协议(?:媒体)?结果|(?:声明式协议)(?:媒体)?结果(?:下载失败|清单|地址))`)
	taskErrorProtocolAnomaly       = regexp.MustCompile(`(?i)(?:声明式协议创建请求没有返回任务\s*ID|声明式协议任务\s+\S+\s+返回未知状态)`)
	taskErrorMaskUnsupported       = regexp.MustCompile(`(?i)(?:协议不支持蒙版编辑|未声明\s*OpenAI\s*Images\s*编辑协议)`)
	taskErrorImageLimitPattern     = regexp.MustCompile(`(?i)(?:图片|视频)协议.*最多(?:支持|发送)\s*(\d+)\s*张(?:参考图|图片)`)
	taskErrorVideoFrameMixPattern  = regexp.MustCompile(`(?i)视频协议不能同时混用首尾帧和角色参考图`)
	taskErrorVideoStartOnlyPattern = regexp.MustCompile(`(?i)视频协议最多支持\s*1\s*张起始图，不支持尾帧`)
	taskErrorVideoRefRulePattern   = regexp.MustCompile(`(?i)(?:视频协议.*参考图|更换(?:视频)?协议)`)
	taskErrorAudioRefPattern       = regexp.MustCompile(`(?i)当前语音协议不支持(?:参考视频或蒙版|此参考素材编码)`)
	taskErrorModeMismatchPattern   = regexp.MustCompile(`(?i)(?:声明式协议(?:结果下载)?不支持生成模式|接口类型\s+\S+\s+不支持.*生成|生成模式尚未实现媒体任务适配器|模型能力与(?:请求)?协议不匹配|当前\s*Gemini\s*文本协议不支持视频生成|视频协议不支持模型)`)
	taskErrorPayloadFormatPattern  = regexp.MustCompile(`(?i)(?:声明式协议暂不支持.*请求体|声明式(?:文本|Agent)\s*请求体必须是\s*JSON\s*对象|二进制协议请求体必须是字节或字符串)`)
	taskErrorMediaTransportPattern = regexp.MustCompile(`(?i)(?:当前协议(?:未声明可配置的\s*JSON\s*素材合同|需要文件或表单上传|要求公网素材\s*URL)|当前\s*JSON\s*视频协议的参考素材不能使用内嵌数据|带遮罩的图片编辑需要文件素材|源图片需要.*可读取的\s*HTTPS\s*地址)`)
	taskErrorDraftChangedPattern   = regexp.MustCompile(`(?i)(?:原任务没有使用当前协议创建样片|原样片缺少渠道和协议版本记录|原样片的渠道、模型或协议版本已变化)`)
	taskErrorDraftDisabledPattern  = regexp.MustCompile(`(?i)(?:当前模型所绑定的协议未开放样片模式|当前上游型号未声明样片能力)`)
	taskErrorDraftResPattern       = regexp.MustCompile(`(?i)(?:所选分辨率不符合上游样片协议|样片必须使用协议声明的分辨率)`)
	taskErrorDraftInputPattern     = regexp.MustCompile(`(?i)当前样片需要填写提示词，或提供协议支持的参考素材`)
	taskErrorCancelUnsupported     = regexp.MustCompile(`(?i)当前上游协议不支持取消`)
	taskErrorUnapprovedImage       = regexp.MustCompile(`(?i)模型协议引用了未获准的图片`)
	taskErrorProtocolJargon        = regexp.MustCompile(`(?i)(?:声明式协议|请求协议|协议适配器|协议插件|宿主适配器|已锁定发行包|原发行包|接口协议|协议参数校验表达式错误)`)
	taskErrorPureTechnicalASCII    = regexp.MustCompile(`^[\w .,:;_/'"()\-]+$`)
	taskErrorTechnicalKeyword      = regexp.MustCompile(`(?i)(?:provider request failed|invalid_request_error|internal_server_error|bad_request|unauthorized|forbidden|not_found|upstream_error|request failed with status code|http\s*\d{3})`)
	taskErrorNetworkPattern        = regexp.MustCompile(`(?i)\b(?:dial tcp|connection refused|connection reset|no such host|i/o timeout|context deadline exceeded|network error|failed to fetch|fetch failed|socket hang up|econnrefused|econnreset|etimedout|broken pipe|unexpected eof|tls handshake timeout)\b`)
	taskErrorInfrastructurePattern = regexp.MustCompile(`(?i)(?:接口请求失败|Request failed with status code|https?://|\b(?:GET|POST|PUT|PATCH|DELETE)\s+["']?|Bad Gateway|Service Unavailable|Gateway Timeout|upstream_error|\bread tcp\b|\bwrite tcp\b)`)
	taskErrorWrappedInterface      = regexp.MustCompile(`(?s)^接口请求失败[:：]\s*(.*)$`)
	taskErrorWrappedRequest        = regexp.MustCompile(`(?is)^Request failed with status code \d{3}\s*[:：-]?\s*(.+)$`)
	taskErrorWrappedStatusPrefix   = regexp.MustCompile(`(?i)^\d{3}(?:\s+(?:Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error|Not Found|Unauthorized|Forbidden|Too Many Requests))?\s*[:：-]?\s*`)
	taskErrorStorageDisabled       = regexp.MustCompile(`(?i)\bUserDisable\b`)
	taskErrorStorageUpload         = regexp.MustCompile(`(?i)(?:参考(?:图片|媒体)上传失败|OSS 上传失败|对象存储|腾讯云 COS|七牛云)`)
)

// userFacingTaskError 把任务里保存的原始错误转换成用户能看懂的中文原因。
func userFacingTaskError(raw string) string {
	return sanitizeUserVisibleError(classifyUserFacingTaskError(raw))
}

func classifyUserFacingTaskError(raw string) string {
	trimmed := strings.TrimSpace(raw)
	raw, unwrappedTaskFailure := unwrapInternalTaskFailure(trimmed)
	if raw == "" {
		return taskErrorDefaultMessage
	}
	lower := strings.ToLower(raw)
	switch {
	case strings.Contains(lower, "input image may be related to copyright"):
		return "版权审核未通过。参考图片可能涉及版权，请更换有权使用的图片后再试。"
	case strings.Contains(lower, "output video may be related to copyright"):
		return "版权审核未通过。生成的视频可能涉及版权，请调整提示词或更换参考素材后再试。"
	}
	if message := taskErrorProtocolMessage(raw); message != "" {
		return message
	}
	if index := strings.Index(raw, "；上游："); index >= 0 {
		prefix := strings.TrimSpace(raw[:index])
		if taskErrorIsModeration(prefix) {
			return taskErrorModerationMessage
		}
		prefixProtocol := taskErrorProtocolMessage(prefix)
		if hint := actionableUpstreamReason(raw[index+len("；上游："):]); hint != "" {
			if prefixProtocol != "" {
				return strings.TrimSuffix(prefixProtocol, "。") + "；" + hint
			}
			if prefix != "" {
				return prefix + "；" + hint
			}
			return hint
		}
		if prefixProtocol != "" {
			return prefixProtocol
		}
		if prefix != "" {
			return prefix
		}
		return taskErrorDefaultMessage
	}
	if taskErrorIsModeration(raw) {
		return taskErrorModerationText(raw)
	}
	providerMessage := taskErrorStructuredProviderMessage(raw)
	if providerMessage == "" {
		providerMessage = taskErrorWrappedProviderMessage(raw)
	}
	display := raw
	if providerMessage != "" {
		display, _ = unwrapInternalTaskFailure(providerMessage)
	}
	if taskErrorIsModeration(display) {
		return taskErrorModerationText(display)
	}
	if message := taskErrorProtocolMessage(display); message != "" {
		return message
	}
	if message := taskErrorStorageMessage(raw); message != "" {
		return message
	}
	if message := taskErrorStorageMessage(display); message != "" {
		return message
	}
	if taskErrorNetworkPattern.MatchString(display) {
		return taskErrorNetworkMessage
	}
	if providerMessage == "" {
		if !strings.Contains(display, "；上游：") {
			switch {
			case taskErrorHasStatus(raw, "429"):
				return "服务当前繁忙，请稍后重试。"
			case taskErrorHasStatus(raw, "401", "403"):
				return "生成服务鉴权失败，请检查渠道配置。"
			case taskErrorHasStatus(raw, "404"):
				return "生成服务地址不可用，请检查渠道配置。"
			case taskErrorHasStatus(raw, "500", "502", "503", "504"):
				return taskErrorUnavailableMessage
			}
		}
		if taskErrorInfrastructurePattern.MatchString(raw) {
			return taskErrorNetworkMessage
		}
	}
	if !strings.Contains(display, "；上游：") && taskErrorIsTechnicalMessage(display, unwrappedTaskFailure || providerMessage != "") {
		return taskErrorModelServiceMessage
	}
	return truncateRunes(display, 240)
}

// userFacingTaskFailure 给任务失败加上"哪一步失败"的前缀，例如"图片生成失败：网络异常。"
func userFacingTaskFailure(task *model.Task) string {
	if task == nil {
		return "任务失败：" + taskErrorDefaultMessage
	}
	reason := userFacingTaskError(task.Error)
	if task.Status == model.TaskStatusCancelled && strings.TrimSpace(task.Error) == "" {
		reason = "任务已取消"
	}
	return userFacingTaskKind(task) + "失败：" + reason
}

func userFacingTaskKind(task *model.Task) string {
	switch {
	case task.Operation == cloudAgentStepOperation || task.Operation == cloudAgentOperation || task.Operation == cloudAgentContextCompactionOperation:
		return "模型调用"
	case task.Type == "canvas_image" || strings.Contains(task.Type, "image"):
		return "图片生成"
	case task.Type == "canvas_video" || strings.HasPrefix(task.Type, "video_") || strings.Contains(task.Type, "video"):
		return "视频生成"
	case strings.Contains(task.Type, "audio"):
		return "音频生成"
	case task.Type == "canvas_text":
		return "文本生成"
	}
	return "任务"
}

// cloudAgentUserFailureMessage 决定 Agent 运行失败时展示给用户的文字。
// 已经是中文、可读的原因（业务错误、任务失败原因）原样展示；内部英文诊断只写日志，
// 用户看到的是可操作的中文提示和诊断号，不会看到 Go/Node 的原始报错。
func cloudAgentUserFailureMessage(runID string, cause error) string {
	if cause == nil {
		return "Agent 执行中断，请重新发送消息"
	}
	var appErr *AppError
	if errors.As(cause, &appErr) && appErr != nil && cloudAgentReadableMessage(appErr.Message) {
		return strings.TrimSpace(appErr.Message)
	}
	if message := cloudAgentInnermostMessage(cause); cloudAgentReadableMessage(message) {
		return message
	} else if strings.EqualFold(message, "step budget exhausted") {
		return "本轮 Agent 已达到最大步骤上限，已完成的画布修改与生成任务已保留；如需继续，请发送后续消息"
	}
	log.Printf("[Agent] internal failure run=%s: %v", runID, cause)
	return "Agent 执行中断，请重新发送消息；如反复出现，请把诊断号 " + runID + " 反馈给管理员"
}

// cloudAgentInnermostMessage 沿包装链找到最内层的错误文字。包装前缀（"load session: "
// 之类）是给日志看的内部上下文，不展示给用户。
func cloudAgentInnermostMessage(err error) string {
	for err != nil {
		next := errors.Unwrap(err)
		if next == nil {
			return strings.TrimSpace(err.Error())
		}
		err = next
	}
	return ""
}

// cloudAgentReadableMessage 只放行"以中文为主、不含地址/堆栈/凭证"的文字。
func cloudAgentReadableMessage(message string) bool {
	message = strings.TrimSpace(message)
	if message == "" || !utf8.ValidString(message) || strings.ContainsAny(message, "\r\n\x00") {
		return false
	}
	han, letters := 0, 0
	for _, r := range message {
		switch {
		case unicode.Is(unicode.Han, r):
			han++
		case r < unicode.MaxASCII && unicode.IsLetter(r):
			letters++
		}
	}
	if han == 0 || letters > han*2 {
		return false
	}
	return safeTaskDiagnosticMessage(message) == truncateRunes(message, 240) && !taskErrorInfrastructurePattern.MatchString(message) && !taskErrorNetworkPattern.MatchString(message)
}

func taskErrorIsModeration(value string) bool {
	return strings.Contains(strings.ToLower(value), "sensitive_words_detected") || strings.Contains(value, "内容审核未通过")
}

func taskErrorModerationText(raw string) string {
	return taskErrorModerationMessage
}

func taskErrorStorageMessage(value string) string {
	switch {
	case value == "":
		return ""
	case taskErrorStorageDisabled.MatchString(value):
		return "对象存储账号已停用，请检查或更换对象存储配置。"
	case taskErrorStorageUpload.MatchString(value):
		return "参考素材上传到对象存储失败，请检查对象存储配置后重试。"
	}
	return ""
}

// Only known upstream failure classes become user hints; never echo upstream text.
func actionableUpstreamReason(value string) string {
	lower := strings.ToLower(value)
	image := strings.Contains(lower, "image") || strings.Contains(lower, "图片") || strings.Contains(lower, "file") || strings.Contains(lower, "参考图")
	tooLarge := strings.Contains(lower, "too large") || strings.Contains(lower, "exceed") || strings.Contains(lower, "超过") || strings.Contains(lower, "25mb") || strings.Contains(lower, "25 mb")
	switch {
	case image && tooLarge:
		return "参考图片超过模型支持的大小限制，请压缩图片后重试。"
	case strings.Contains(lower, "model_not_found") || strings.Contains(lower, "model not found") || strings.Contains(lower, "无可用渠道"):
		return "当前模型暂无可用渠道，请更换模型或联系管理员。"
	case image && (strings.Contains(lower, "unsupported size") || strings.Contains(lower, "图片尺寸不支持") || strings.Contains(lower, "unsupported format") || strings.Contains(lower, "图片格式不支持")):
		return "参考图片的尺寸或格式不符合模型要求，请调整图片后重试。"
	}
	return ""
}

var userVisibleTaskID = regexp.MustCompile("(?i)\\btask[_-][a-z0-9][a-z0-9_-]{2,}\\b")

func sanitizeUserVisibleError(value string) string {
	if message := taskErrorProtocolMessage(value); message != "" {
		return message
	}
	return userVisibleTaskID.ReplaceAllString(redactUpstreamAddress(value), "[任务标识已隐藏]")
}

func unwrapInternalTaskFailure(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !taskErrorInternalWrapper.MatchString(trimmed) {
		return trimmed, false
	}
	unwrapped := strings.TrimSpace(taskErrorInternalWrapper.ReplaceAllString(trimmed, ""))
	if unwrapped != "" {
		return unwrapped, true
	}
	return trimmed, false
}

func taskErrorProtocolMessage(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	switch {
	case taskErrorGenericFailureState.MatchString(text):
		return taskErrorModelServiceMessage
	case taskErrorConfigUpdatedPattern.MatchString(text):
		return taskErrorConfigUpdatedMessage
	case taskErrorModelDisabledPattern.MatchString(text):
		return taskErrorModelDisabledMessage
	case taskErrorSecretKeyPattern.MatchString(text):
		return "当前模型服务密钥未配置完整，请检查渠道配置或换用其他模型。"
	case taskErrorEmptyResultPattern.MatchString(text):
		return taskErrorEmptyResultMessage
	case taskErrorResultFetchPattern.MatchString(text):
		return taskErrorResultFetchMessage
	case taskErrorProtocolAnomaly.MatchString(text):
		return "模型服务响应异常，请稍后重试。"
	case taskErrorMaskUnsupported.MatchString(text):
		return "当前模型不支持局部蒙版编辑，请移除蒙版或换用其他模型。"
	}
	if match := taskErrorImageLimitPattern.FindStringSubmatch(text); len(match) > 1 {
		return "当前模型最多支持 " + match[1] + " 张参考图，请减少参考图后重试。"
	}
	switch {
	case taskErrorVideoFrameMixPattern.MatchString(text):
		return "当前视频模型不支持同时使用首尾帧和角色参考图，请调整参考图后重试。"
	case taskErrorVideoStartOnlyPattern.MatchString(text):
		return "当前视频模型仅支持 1 张起始图且不支持尾帧，请移除尾帧或换用其他模型。"
	case taskErrorVideoRefRulePattern.MatchString(text):
		return "当前视频模型暂不支持该参考图组合，请调整参考图或换用其他模型。"
	case taskErrorAudioRefPattern.MatchString(text):
		return "当前音频模型不支持该参考素材，请更换素材或换用其他模型。"
	case taskErrorModeMismatchPattern.MatchString(text):
		return "所选模型不支持当前生成方式，请切换其他模型后再试。"
	case taskErrorPayloadFormatPattern.MatchString(text):
		return "当前模型暂不支持本次请求内容，请换用其他模型后再试。"
	case taskErrorMediaTransportPattern.MatchString(text):
		return "参考素材无法发送给当前模型，请重新上传素材或换用其他模型。"
	case taskErrorDraftChangedPattern.MatchString(text):
		return "原样片对应的模型配置已更新，请重新生成样片。"
	case taskErrorDraftDisabledPattern.MatchString(text):
		return "当前模型不支持样片模式，请关闭样片模式或换用其他模型。"
	case taskErrorDraftResPattern.MatchString(text):
		return "当前分辨率不支持样片模式，请切换分辨率后重试。"
	case taskErrorDraftInputPattern.MatchString(text):
		return "请填写提示词或添加参考素材后再生成。"
	case taskErrorCancelUnsupported.MatchString(text):
		return "当前模型暂不支持中途取消，费用正在核对中。"
	case taskErrorUnapprovedImage.MatchString(text):
		return "引用了未授权的参考图片，请重新选择参考图后再试。"
	case taskErrorProtocolJargon.MatchString(text):
		return taskErrorModelServiceMessage
	}
	return ""
}

func taskErrorIsTechnicalMessage(value string, fromProviderFailure bool) bool {
	text := strings.TrimSpace(value)
	if text == "" {
		return false
	}
	if strings.Contains(text, "HTTP ") && hasHanRune(text) {
		return false
	}
	if taskErrorTechnicalKeyword.MatchString(text) {
		return true
	}
	return fromProviderFailure && !hasHanRune(text) && taskErrorPureTechnicalASCII.MatchString(text) && len(text) > 18
}

func hasHanRune(value string) bool {
	for _, r := range value {
		if unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}

func taskErrorHasStatus(value string, statuses ...string) bool {
	for _, status := range statuses {
		if regexp.MustCompile(`\b` + status + `\b`).MatchString(value) {
			return true
		}
	}
	return false
}

func taskErrorStructuredProviderMessage(raw string) string {
	for index := strings.Index(raw, "{"); index >= 0; {
		var payload any
		if json.Unmarshal([]byte(strings.TrimSpace(raw[index:])), &payload) == nil {
			if message := taskErrorPayloadMessage(payload); message != "" {
				return message
			}
		}
		next := strings.Index(raw[index+1:], "{")
		if next < 0 {
			break
		}
		index += next + 1
	}
	return ""
}

func taskErrorWrappedProviderMessage(raw string) string {
	var wrapped string
	if match := taskErrorWrappedInterface.FindStringSubmatch(raw); match != nil {
		wrapped = match[1]
	} else if match := taskErrorWrappedRequest.FindStringSubmatch(raw); match != nil {
		wrapped = match[1]
	} else {
		return ""
	}
	message := strings.TrimSpace(taskErrorWrappedStatusPrefix.ReplaceAllString(wrapped, ""))
	if message == "" || taskErrorInfrastructurePattern.MatchString(message) {
		return ""
	}
	return message
}

func taskErrorPayloadMessage(payload any) string {
	switch value := payload.(type) {
	case string:
		return strings.TrimSpace(value)
	case map[string]any:
		if nested, ok := value["error"].(map[string]any); ok {
			if message := taskErrorPayloadMessage(nested); message != "" {
				return message
			}
		}
		for _, key := range []string{"message", "msg", "detail"} {
			if text, ok := value[key].(string); ok && strings.TrimSpace(text) != "" {
				return strings.TrimSpace(text)
			}
		}
		if text, ok := value["error"].(string); ok {
			return strings.TrimSpace(text)
		}
	}
	return ""
}
