package app

import (
	"errors"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

// CloudAgentWorkspaceKey derives the private Agent persistence key from the authenticated membership.
func (s *Service) CloudAgentWorkspaceKey(actorID, teamID string) (string, error) {
	if teamID == "" {
		return actorID, nil
	}
	member, err := s.requireTeamMember(actorID, teamID, teamContent)
	if err != nil {
		return "", err
	}
	return model.TeamAgentContentKey(member.ID), nil
}

func cloudAgentWorkspaceMember(repo *repository.Repository, ownerID string) (*model.TeamMembership, error) {
	membershipID, team := model.TeamAgentMembershipID(ownerID)
	if !team {
		return nil, nil
	}
	member, err := repo.ActiveTeamAgentMembership(membershipID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, teamError(403, "team_access_denied", "你没有访问该空间的权限")
	}
	return member, err
}

func cloudAgentCanvasOwner(repo *repository.Repository, ownerID string) (string, error) {
	member, err := cloudAgentWorkspaceMember(repo, ownerID)
	if err != nil {
		return "", err
	}
	if member != nil {
		return model.TeamContentKey(member.TeamID), nil
	}
	return ownerID, nil
}

func (s *Service) admitCloudAgentMediaTask(runOwnerID string, req CreateTaskRequest) (*model.Task, error) {
	member, err := cloudAgentWorkspaceMember(s.repo, runOwnerID)
	if err != nil {
		return nil, err
	}
	if member == nil {
		return s.CreateTask(runOwnerID, req)
	}
	mode := stringValue(req.Input["mode"])
	if !teamGenerationOperation(mode, req.Type, req.Operation) || mode == "text" {
		return nil, BadAuthRequest("团队 Agent 不支持此媒体生成操作")
	}
	req.contentOwnerID = model.TeamContentKey(member.TeamID)
	canvas, err := s.repo.CanvasProjectMetadataForUser(req.contentOwnerID, req.ProjectID)
	if err != nil {
		return nil, teamNotFound(err)
	}
	req.ProjectID = ""
	if config, ok := req.Input["config"].(map[string]any); ok && mode == "video" {
		config["videoArkPrivateAssetUpload"] = "false"
	}
	task, err := s.CreateTask(member.UserID, req)
	if err != nil {
		return nil, err
	}
	order := req.creationPrepare.Order
	if order == nil || order.Capability != mode || !repository.SupportsTeamGenerationBilling(order.Capability, order.BillingMode) {
		return nil, BadAuthRequest("模型不支持团队积分封顶")
	}
	if err := s.validateTeamGenerationMediaTransport(task); err != nil {
		return nil, err
	}
	task.ProjectID = canvas.ID
	order.TeamID, order.MembershipID = member.TeamID, member.ID
	order.Scene, order.BillingAccountID = "team_"+mode, model.TeamMemberCreditAccountID(member.ID)
	order.ChargeLimitSet, order.ChargeLimitMicrocredits = true, order.AmountMicrocredits
	metadata, _ := req.Input["metadata"].(map[string]any)
	order.TeamCostAttribution = model.TeamOrderAttribution(canvas.ID, canvas.Title, metadata)
	return task, nil
}

func cloudAgentMediaTask(repo *repository.Repository, runOwnerID, runID, taskID string) (*model.Task, error) {
	if _, team := model.TeamAgentMembershipID(runOwnerID); !team {
		return repo.TaskForUser(runOwnerID, taskID)
	}
	task, err := repo.Task(taskID)
	if err != nil {
		return nil, err
	}
	if _, team := model.TeamIDFromContentKey(task.UserID); !team || task.AgentRunID != runID {
		return nil, gorm.ErrRecordNotFound
	}
	return task, nil
}

func (s *Service) requireCloudAgentAccess(ownerID string) error {
	if _, team := model.TeamAgentMembershipID(ownerID); team {
		if err := s.RequireFeature(FeatureTeams); err != nil {
			return err
		}
		if err := s.RequireFeature(FeatureCredits); err != nil {
			return err
		}
		_, err := cloudAgentWorkspaceMember(s.repo, ownerID)
		return err
	}
	return s.RequireSkillAccess(ownerID)
}
