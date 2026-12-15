package app

import (
	"fmt"
	"log/slog"

	"yingce/backend/internal/model"
)

// 运行时事件与模型调度并发到达。先锁定运行，再在最新检查点上应用本次增量，
// 避免旧状态覆盖其他事件的计数、工具回执和已追加的日志。
func (s *Service) mutateCloudAgentPiEvent(userID, runID string, apply func(*model.CloudAgentExecution, *cloudAgentRuntime) error) error {
	return s.repo.MutateCloudAgentEvent(userID, runID, func(current *model.CloudAgentExecution) error {
		if cloudAgentRunTerminal(current.Status) {
			return nil
		}
		state, err := cloudAgentDecode(current)
		if err != nil {
			return err
		}
		if err := apply(current, &state); err != nil {
			return err
		}
		return cloudAgentSave(current, &state)
	})
}

func (s *Service) handleMessageStart(userID, runID string, data map[string]any) (any, error) {
	err := s.mutateCloudAgentPiEvent(userID, runID, func(_ *model.CloudAgentExecution, state *cloudAgentRuntime) error {
		state.IsGenerating = true
		return nil
	})
	return map[string]any{"ok": err == nil}, err
}

func (s *Service) handleMessageDelta(userID, runID string, data map[string]any) (any, error) {
	delta, _ := data["delta"].(string)
	messageID, _ := data["messageId"].(string)
	slog.Debug("agent message_delta", "run", runID, "message_id", messageID, "len", len(delta))

	// 推送实时增量到前端
	if err := s.broadcastAgentEvent(userID, runID, "message_delta", map[string]any{
		"delta":     delta,
		"messageId": messageID,
	}); err != nil {
		return nil, err
	}

	return map[string]any{"ok": true}, nil
}

func (s *Service) handleMessageEnd(userID, runID string, data map[string]any) (any, error) {
	slog.Debug("agent message_end", "run", runID, "role", data["role"])

	// 检查消息角色，防止将用户消息误认为助手消息
	role, _ := data["role"].(string)
	if role == "user" {
		// 这是用户消息结束，不是助手响应，直接返回
		slog.Debug("agent message_end ignored", "run", runID, "role", "user")
		return map[string]any{"ok": true, "ignored": true, "reason": "user message"}, nil
	}

	// 只处理助手消息结束
	if role != "assistant" {
		slog.Debug("agent message_end ignored", "run", runID, "role", role)
		return map[string]any{"ok": true, "ignored": true, "reason": fmt.Sprintf("non-assistant role: %s", role)}, nil
	}

	var count int
	err := s.mutateCloudAgentPiEvent(userID, runID, func(_ *model.CloudAgentExecution, state *cloudAgentRuntime) error {
		state.IsGenerating = false
		state.PiAssistantResponses++
		count = state.PiAssistantResponses
		return nil
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "assistantResponses": count}, nil
}

func (s *Service) handleError(userID, runID string, data map[string]any) (any, error) {
	errorMsg, _ := data["error"].(string)
	slog.Warn("agent runtime error", "run", runID, "error", errorMsg)
	err := s.mutateCloudAgentPiEvent(userID, runID, func(_ *model.CloudAgentExecution, state *cloudAgentRuntime) error {
		state.IsGenerating = false
		state.LastError = errorMsg
		return nil
	})
	return map[string]any{"ok": err == nil}, err
}

func (s *Service) broadcastAgentEvent(userID, runID, kind string, payload map[string]any) error {
	return s.mutateCloudAgentPiEvent(userID, runID, func(_ *model.CloudAgentExecution, state *cloudAgentRuntime) error {
		state.event(runID, kind, payload)
		return nil
	})
}
