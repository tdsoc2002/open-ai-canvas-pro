package app

import (
	"strings"
	"testing"

	"yingce/backend/internal/model"
)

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
