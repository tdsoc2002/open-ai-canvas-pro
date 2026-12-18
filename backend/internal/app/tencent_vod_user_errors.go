package app

import (
	"encoding/json"
	"strings"
)

const vodVideoErrorPrefix = "[VOD.Video "

// 插件只提取 Message。保留错误码及其来源，接口错误和异步任务的 FailedOperation 含义不同。
func tencentVODVideoFailure(body []byte, message string) string {
	var result struct {
		Response struct {
			Error         struct{ Code string }
			AigcVideoTask struct{ ErrCodeExt string }
		}
	}
	if json.Unmarshal(body, &result) != nil {
		return message
	}
	code := result.Response.Error.Code
	if code == "" {
		code = result.Response.AigcVideoTask.ErrCodeExt
		if code == "FailedOperation" {
			code = "AigcVideoTask.FailedOperation"
		}
	}
	return vodVideoErrorPrefix + code + "] " + message
}

// 历史任务只保存了模型消息。明确的审核对象比外层通用错误码更具体。
func tencentVODVideoHint(raw string) string {
	lower := strings.ToLower(raw)
	switch {
	case strings.Contains(lower, "input image may be related to copyright"):
		return "版权审核未通过。参考图片可能涉及版权，请更换有权使用的图片后再试。"
	case strings.Contains(lower, "output video may be related to copyright"):
		return "版权审核未通过。生成的视频可能涉及版权，请调整提示词或更换参考素材后再试。"
	case strings.Contains(lower, "green net check rejected text (input)"):
		return vodPromptHint
	case strings.Contains(lower, "green net check rejected image (input)"):
		return "参考图片未通过内容审核。请检查并更换参考图片后重新生成。"
	case strings.Contains(lower, "green net check rejected video (input)"):
		return "参考视频未通过内容审核。请检查并更换参考视频后重新生成。"
	case strings.Contains(lower, "green net check rejected audio (input)"):
		return "参考音频未通过内容审核。请检查并更换参考音频后重新生成。"
	case strings.Contains(lower, "green net check rejected video (output)"):
		return "生成的视频未通过内容审核。请调整画面描述或更换参考素材后重新生成。"
	}
	_, detail, ok := strings.Cut(raw, vodVideoErrorPrefix)
	code, _, _ := strings.Cut(detail, "]")
	if code == "InvalidParameter.VoilationContent" {
		return vodPromptHint
	}
	if strings.Contains(lower, "datainspectionfailed") || strings.Contains(lower, "datainspectionerror") {
		return vodModerationHint
	}
	if !ok {
		return ""
	}
	if strings.Contains(lower, "not support this modelversion") {
		return "所选模型版本不支持这次生成。请切换模型版本后重新生成。"
	}
	switch code {
	case "ContentModerationFailed":
		return vodModerationHint
	case "InvalidParameter.MediaFormat":
		return "参考素材的格式不受支持。请转换为模型支持的格式后重新上传。"
	case "InvalidParameterValue.FileId":
		return "找不到引用的素材文件。请重新上传素材并再次选择。"
	case "InvalidParameterValue.SessionContextTooLong", "InvalidParameterValue.SessionIdTooLong":
		return "任务附带的会话信息过长。请切换其他视频模型，无需缩短提示词。"
	case "InvalidParameterValue.SubAppId", "FailedOperation.InvalidVodUser":
		return "当前视频生成应用未正确开通或配置。请先使用其他模型生成视频。"
	case "InvalidParameter", "InvalidParameterValue":
		return "视频参数不符合模型要求。请检查时长、画幅和分辨率是否符合所选模型的限制。"
	case "RequestLimitExceeded":
		return "同时生成的视频数量已达上限。请等正在生成的任务结束后再提交。"
	case "AigcVideoTask.FailedOperation":
		return "视频生成队列拥堵。请稍后重新提交，或选择其他视频模型。"
	case "ResourceInsufficient":
		return "当前模型的生成资源不足。请稍后重试或选择其他视频模型。"
	case "ResourceNotFound":
		return "找不到任务所需的资源。请检查参考素材是否仍可打开，必要时重新上传。"
	case "LimitExceeded.Quota":
		return "当前视频服务的使用额度已达上限。请切换其他视频模型。"
	case "UnauthorizedOperation", "UnauthorizedOperation.NotInWhiteList":
		return "当前应用没有这项视频生成权限。请切换其他视频模型。"
	case "OperationCanceled":
		return "视频生成已取消。需要继续生成时，请重新提交。"
	case "TaskTimeout":
		return "视频生成超过了处理时限。请稍后重新生成，或尝试缩短视频时长。"
	case "InternalError":
		return "视频处理时发生内部错误。请稍后重新提交，无需修改提示词。"
	case "ModelGenerateFailed":
		return "模型没有生成视频，也未说明具体原因。请重新生成或切换视频模型。"
	default:
		return "本次请求没有返回视频或明确原因。请稍后重新提交或切换视频模型。"
	}
}

const (
	vodPromptHint     = "提示词未通过内容审核。请检查是否有错别字或容易引起误解的用词，修改后重新生成。"
	vodModerationHint = "内容未通过审核，未标明具体是哪一项。请检查提示词和参考素材后重新生成。"
)
