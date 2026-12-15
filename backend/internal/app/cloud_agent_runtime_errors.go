// 画布 Agent 面向用户的错误文案净化。
//
// 模型、工具与上游媒体服务的原始错误可能包含密钥、内部地址或冗长堆栈；
// 这里统一转换成可读、可展示的中文说明，原始错误只进诊断日志。

package app

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"log"
	"strings"
	"unicode/utf8"

	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

// 文本任务预检尚未写入任务或冻结积分。只携带安全诊断跨越运行时边界。
type cloudAgentStepAdmissionError struct {
	step                   int
	phase, reason, message string
	code                   int
	retryable              bool
}

func (e *cloudAgentStepAdmissionError) Error() string { return e.message }

func cloudAgentStepAdmissionFailure(runID string, step int, phase string, cause error) *cloudAgentStepAdmissionError {
	failure := &cloudAgentStepAdmissionError{step: step, phase: phase, code: kernel.CodeInternal, reason: "model_step_admission_failed"}
	detail := map[string]string{
		"input":           "请检查输入和引用素材",
		"model_selection": "请检查模型是否可用以及是否支持当前输入",
		"capacity":        "请检查任务队列和存储空间",
		"protocol":        "请检查模型渠道的协议配置",
		"project":         "请检查项目状态和访问权限",
		"billing":         "请检查模型计价和本轮积分预算",
	}[phase]
	var appErr *AppError
	if errors.As(cause, &appErr) {
		failure.retryable = appErr.Retryable || appErr.Status == kernel.CodeTooManyRequests || appErr.Status == kernel.CodeUnavailable || appErr.Status == kernel.CodeTimeout
		if appErr.Code != 0 {
			failure.code = appErr.Code
		} else if appErr.Status != 0 {
			failure.code = appErr.Status
		}
		if appErr.Reason != "" {
			failure.reason = string(appErr.Reason)
		}
		if cloudAgentSafeUserMessage(appErr.Message) {
			detail = appErr.Message
		}
	} else {
		switch reason := agentModelErrorReason(cause); reason {
		case agentModelFailureTimeout, agentModelFailureReset, agentModelFailureRefused, agentModelFailureEOF, agentModelFailureTransient:
			failure.reason, failure.retryable = string(reason), true
		}
		if errors.Is(cause, driver.ErrBadConn) {
			failure.reason, failure.retryable = "database_connection_lost", true
		}
		if failure.retryable {
			failure.code = kernel.CodeUnavailable
			detail = "服务连接暂时异常，请稍后重试"
		}
	}
	log.Printf("[Agent] model step admission failed run=%s step=%d phase=%s type=%T code=%d reason=%s retryable=%t", runID, step, phase, cause, failure.code, failure.reason, failure.retryable)
	failure.message = fmt.Sprintf("第 %d 步文本任务未提交，%s", step, firstNonEmpty(detail, "请稍后重试"))
	return failure
}

// Only expose known failure categories; raw provider errors can contain URLs and credentials.
func cloudAgentModelFailure(task *model.Task) (string, string) {
	detail, reason := "模型任务未成功", "model_task_failed"
	switch agentModelTaskReason(task) {
	case agentModelFailureSubmission:
		return "上一次对话模型调用的受理状态待确认，已停止自动重发。请在任务中心查看模型任务 " + task.ID + " 并核对积分订单。", string(agentModelFailureSubmission)
	case agentModelFailureDNS:
		return "模型服务域名解析失败，请检查渠道域名和后端 DNS 配置；本轮已停止。请在任务中心检查模型任务 " + task.ID, string(ReasonUpstreamDNSFailed)
	case agentModelFailureEmpty:
		// 思考模型的典型失败：整个输出预算被推理吃掉，正文与工具调用皆空。
		detail, reason = "上游连续返回空内容（通常是思考占满输出预算）；已自动关思考并放大预算重试仍失败，建议换用非思考模型或调小上下文", "model_empty_output"
	case agentModelFailureStepTimeout:
		detail, reason = "单步模型调用超过执行时限仍未返回（长思考或上下文过大时常见）；已自动关思考重试仍超时，可在管理端调大 Agent 单步超时", "model_step_timeout"
	case agentModelFailureReset:
		detail, reason = "模型连接被对端或中间网络设备重置", "model_connection_reset"
	case agentModelFailureTimeout:
		detail, reason = "模型请求超时", "model_request_timeout"
	case agentModelFailureRefused:
		detail, reason = "无法连接模型服务（连接被拒绝）", "model_connection_refused"
	}
	return detail + "；本轮已停止。请在任务中心检查模型任务 " + task.ID, reason
}

func cloudAgentSafeToolError(err error) string {
	if err == nil {
		return ""
	}
	var readLoopErr *cloudAgentReadLoopError
	if errors.As(err, &readLoopErr) {
		return readLoopErr.Error()
	}
	var appErr *AppError
	if errors.As(err, &appErr) && appErr != nil {
		message := strings.TrimSpace(appErr.Message)
		if cloudAgentSafeUserMessage(message) {
			return message
		}
	}
	return "工具执行失败，请检查输入或稍后重试"
}

func cloudAgentSafeUserMessage(message string) bool {
	if message == "" || !utf8.ValidString(message) || strings.ContainsAny(message, "\x00\r\n") || utf8.RuneCountInString(message) > 240 {
		return false
	}
	lower := strings.ToLower(message)
	for _, marker := range []string{
		"http://", "https://", "ftp://", "file://", "authorization", "cookie", "secret", "token", "api_key", "apikey", "x-api-key",
		"/var/", "/tmp/", "\\", "stack trace", "traceback", " at ", "sql:", "sqlite", "postgres",
	} {
		if strings.Contains(lower, marker) {
			return false
		}
	}
	return true
}

// cloudAgentSafeMediaTaskError preserves a short, user-facing task diagnostic
// while refusing provider details that commonly contain URLs, credentials, or
// internal request metadata. Task.Error is not a safe presentation field.
func cloudAgentSafeMediaTaskError(task *model.Task) string {
	if task == nil || strings.TrimSpace(task.Error) == "" {
		return "媒体任务未成功"
	}
	// 与画布节点展示同一套分类：网络/审核/存储/HTTP 状态归类，可读的供应商原因原样保留。
	return userFacingTaskError(task.Error)
}
