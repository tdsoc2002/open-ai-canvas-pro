package app

import (
	"fmt"

	"yingce/backend/internal/model"
)

// SDK 的参数校验发生在 /tool 之前；回填真实失败，保持调用游标与运行时一致。
func (s *Service) handlePiToolValidationFailure(userID, runID string, data map[string]any) (any, error) {
	callID, toolName := stringField(data, "callId"), stringField(data, "toolName")
	err := s.mutateCloudAgentPiEvent(userID, runID, func(current *model.CloudAgentExecution, state *cloudAgentRuntime) error {
		if _, recorded := cloudAgentToolMessage(state, callID); recorded {
			return nil
		}
		if state.CallIndex < 0 || state.CallIndex >= len(state.Calls) {
			return fmt.Errorf("工具调用 %q 没有对应的模型工具调用", callID)
		}
		call := state.Calls[state.CallIndex]
		if call.ID != callID || call.Function.Name != toolName {
			return fmt.Errorf("工具调用 %q 与模型声明的工具调用不一致", callID)
		}
		result := map[string]any{
			"phase": "validation", "taskSubmitted": false,
			"validationError": stringField(data, "error"),
		}
		argumentErr := &cloudAgentArgumentError{BadAuthRequest("工具参数不符合声明，本次调用未执行；请按返回的 parameters 修正参数")}
		cloudAgentRecordToolResult(current, state, call, result, argumentErr)
		return nil
	})
	return map[string]any{"ok": err == nil}, err
}
