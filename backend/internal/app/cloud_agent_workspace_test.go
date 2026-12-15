package app

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestTeamAgentStepAdmissionAfterCanvasRead(t *testing.T) {
	for _, tc := range []struct {
		name       string
		failure    error
		failures   int
		wantReason string
	}{
		{"temporary", context.DeadlineExceeded, 1, ""},
		{"permanent", BadAuthRequest("任务队列已满"), 1, "invalid_argument"},
		{"exhausted", context.DeadlineExceeded, cloudAgentModelStepRetries + 1, string(agentModelFailureTimeout)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db := newTeamGenerationTestService(t)
			s.legacyCloudAgentRootTask = false
			s.cloudAgentModelRetryBase = time.Millisecond
			req := agentTestRequest()
			if err := db.Create(&model.CanvasProject{ID: req.CanvasID, UserID: model.TeamContentKey("team"), PayloadJSON: `{"nodes":[],"connections":[]}`}).Error; err != nil {
				t.Fatal(err)
			}
			owner, err := s.CloudAgentWorkspaceKey("worker", "team")
			if err != nil {
				t.Fatal(err)
			}
			run, err := s.CreateCloudAgentRun(owner, req, "")
			if err != nil {
				t.Fatal(err)
			}
			messages := []map[string]any{{"role": "user", "content": req.Prompt}}
			interjectionModelStep(t, s, db, owner, run.ID, messages, `{"toolCalls":[{"id":"read-1","type":"function","function":{"name":"canvas_get_state","arguments":"{}"}}]}`)
			record, err := s.repo.CloudAgent(owner, run.ID)
			if err != nil {
				t.Fatal(err)
			}
			state, err := cloudAgentDecode(record)
			if err != nil || len(state.Calls) != 1 {
				t.Fatalf("missing read call: %v", err)
			}
			if _, err := s.executeCloudAgentRuntimeTool(t.Context(), owner, run.ID, state.Calls[0]); err != nil {
				t.Fatal(err)
			}

			// 只在第二步预检查询活动任务数量时注入错误。
			injected := 0
			if err := db.Callback().Query().Before("gorm:query").Register("test:step_admission", func(tx *gorm.DB) {
				_, task := tx.Statement.Model.(*model.Task)
				_, count := tx.Statement.Dest.(*int64)
				if task && count && injected < tc.failures {
					injected++
					tx.AddError(tc.failure)
				}
			}); err != nil {
				t.Fatal(err)
			}
			if tc.wantReason == "" {
				interjectionModelStep(t, s, db, owner, run.ID, messages, `{"text":"继续","toolCalls":[]}`)
			} else {
				ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
				defer cancel()
				_, err = s.cloudAgentPiModel(ctx, owner, run.ID, interjectionModelPayload(t, messages))
				var admission *cloudAgentStepAdmissionError
				if !errors.As(err, &admission) || admission.reason != tc.wantReason || admission.step != 2 || admission.phase != "capacity" {
					t.Fatalf("unexpected failure: %v", err)
				}
				if tc.name == "permanent" && (admission.retryable || !strings.Contains(err.Error(), "任务队列已满")) {
					t.Fatalf("unexpected rejection: %+v", admission)
				}
			}
			record, err = s.repo.CloudAgent(owner, run.ID)
			if err != nil {
				t.Fatal(err)
			}
			state, err = cloudAgentDecode(record)
			if err != nil {
				t.Fatal(err)
			}
			reads, failed := 0, 0
			for _, event := range state.Events {
				if event.Type == "tool_completed" {
					reads++
				}
				if event.Type == "run_failed" {
					failed++
					if event.Payload["phase"] != "capacity" || event.Payload["taskSubmitted"] != false || event.Payload["reason"] != tc.wantReason {
						t.Fatalf("missing admission diagnostic: %+v", event.Payload)
					}
				}
			}
			wantTasks, wantFailed := 1, 1
			if tc.wantReason == "" {
				wantTasks, wantFailed = 2, 0
			}
			orders, err := s.repo.BillingOrdersByTaskIDs(owner, state.TaskIDs)
			// 任务历史还包含不计费的根任务。
			if err != nil || injected != tc.failures || reads != 1 || failed != wantFailed || len(state.TaskIDs) != wantTasks+1 || len(orders) != wantTasks {
				t.Fatalf("injected=%d reads=%d failures=%d tasks=%d orders=%d err=%v", injected, reads, failed, len(state.TaskIDs), len(orders), err)
			}
		})
	}
}

func TestTeamAgentConcurrentRuntimeEvents(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	svc.legacyCloudAgentRootTask = false
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	pool.SetMaxOpenConns(1)
	owner, err := svc.CloudAgentWorkspaceKey("worker", "team")
	if err != nil {
		t.Fatal(err)
	}
	req := agentTestRequest()
	if err := db.Create(&model.CanvasProject{ID: req.CanvasID, UserID: model.TeamContentKey("team"), PayloadJSON: `{"nodes":[]}`}).Error; err != nil {
		t.Fatal(err)
	}
	view, err := svc.CreateCloudAgentRun(owner, req, "")
	if err != nil {
		t.Fatal(err)
	}
	initial, err := svc.repo.CloudAgent(owner, view.ID)
	if err != nil {
		t.Fatal(err)
	}
	const n = 10
	start := make(chan struct{})
	done := make(chan error, 2*n)
	for i := range n {
		go func() {
			<-start
			_, err := svc.handleMessageEnd(owner, view.ID, map[string]any{"role": "assistant"})
			done <- err
		}()
		go func() {
			<-start
			done <- svc.broadcastAgentEvent(owner, view.ID, "context_pressure", map[string]any{"estimatedInputTokens": i + 1})
		}()
	}
	close(start)
	for range 2 * n {
		if err := <-done; err != nil {
			t.Error(err)
		}
	}
	run, err := svc.repo.CloudAgent(owner, view.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, err := cloudAgentDecode(run)
	if err != nil {
		t.Fatal(err)
	}
	if state.PiAssistantResponses != n || run.EventCount-initial.EventCount != n {
		t.Fatalf("lost concurrent events: responses=%d events=%d", state.PiAssistantResponses, run.EventCount-initial.EventCount)
	}
	err = svc.repo.MutateCloudAgent(owner, view.ID, initial.Revision, func(*model.CloudAgentExecution, *repository.Repository) error {
		t.Fatal("stale business write was accepted")
		return nil
	})
	if !errors.Is(err, repository.ErrCreationConflict) {
		t.Fatalf("stale revision: %v", err)
	}
}

func TestTeamAgentSkillLibraryIsPrivateToMembership(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	skillAdministratorFixture(t, db, "author")
	skill, err := svc.CreateSkill("author", SkillMutationRequest{SkillName: "分镜方法", Description: "公共分镜技能", Instruction: "# 分镜方法\n\n先确定镜头目标", Tag: "drama"})
	if err != nil {
		t.Fatal(err)
	}
	owner := model.TeamAgentContentKey("worker-member")
	if _, err := svc.SetSkillAdded(owner, skill.SkillID, true); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"worker", model.TeamAgentContentKey("owner-member")} {
		if _, err := svc.cloudAgentBuildSkillPool(id, "", []string{skill.SkillID}); err == nil {
			t.Fatal("技能安装状态跨空间或成员复用")
		}
	}
	pool, err := svc.cloudAgentBuildSkillPool(owner, "", []string{skill.SkillID})
	if err != nil || pool.Versions[skill.SkillID] != skill.VersionID {
		t.Fatal("成员未能固定已安装的技能", err)
	}
	if err := db.Model(&model.Skill{}).Where("id = ?", skill.SkillID).Update("is_private", true).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.cloudAgentBuildSkillPool(owner, "", []string{skill.SkillID}); err == nil {
		t.Fatal("技能转为私有后仍可固定")
	}
}

func TestTeamCloudAgentReadsSharedCanvasAndReservesMemberCredits(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	svc.legacyCloudAgentRootTask = false
	canvas := model.CanvasProject{
		ID: "agent-canvas", UserID: model.TeamContentKey("team"), Title: "团队分镜",
		PayloadJSON: `{"nodes":[{"id":"note","type":"text","metadata":{"content":"团队剧本正文"}}],"connections":[]}`,
	}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	ownerID, err := svc.CloudAgentWorkspaceKey("worker", "team")
	if err != nil {
		t.Fatal(err)
	}
	req := agentTestRequest()
	view, err := svc.CreateCloudAgentRun(ownerID, req, "")
	if err != nil {
		t.Fatal(err)
	}
	run, err := svc.repo.CloudAgent(ownerID, view.ID)
	if err != nil {
		t.Fatal(err)
	}
	state, err := cloudAgentDecode(run)
	if err != nil {
		t.Fatal(err)
	}
	var call cloudAgentCall
	call.Function.Name, call.Function.Arguments = "canvas_read_text", `{"nodeId":"note"}`
	value, err := cloudAgentReadToolCached(svc.repo, ownerID, &state, call, svc)
	if err != nil {
		t.Fatal(err)
	}
	if text := stringValue(value.(map[string]any)["content"]); !strings.Contains(text, "团队剧本正文") {
		t.Fatalf("unexpected canvas content: %q", text)
	}
	if cloudAgentToolAllowed(state.Request, "canvas_apply_ops") || cloudAgentToolAllowed(state.Request, "mcp_call_tool") {
		t.Fatal("team Agent admitted a write tool")
	}

	for _, otherOwner := range []string{"worker", model.TeamAgentContentKey("owner-member")} {
		if _, err := svc.CloudAgentConversationSummaryByID(otherOwner, view.ConversationID); err == nil {
			t.Fatal("private conversation visible outside the originating membership")
		}
	}
	step := creationTextRequest()
	step.ProjectID, step.Operation = canvas.ID, cloudAgentStepOperation
	step.Input["agentRequests"] = map[string]any{"canonical": state.Canonical}
	if err := svc.enqueueCloudAgentTask(run, &state, step, nil); err != nil {
		t.Fatal(err)
	}
	orders, err := svc.repo.BillingOrdersByTaskIDs(ownerID, state.TaskIDs)
	if err != nil {
		t.Fatal(err)
	}
	order, found := orders[state.ActiveTaskID]
	if !found || len(orders) != 1 || order.UserID != "worker" || order.TeamID != "team" || order.BillingAccountID != model.TeamMemberCreditAccountID("worker-member") || order.AmountMicrocredits != 50_000 || order.TeamCanvasID != canvas.ID {
		t.Fatalf("unexpected team member reservation: %+v", order)
	}
}
