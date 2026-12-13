package app

import (
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func (s *Service) ListSubteams(actor, id string) ([]repository.CompanyGroup, error) {
	member, err := s.requireTeamMember(actor, id, teamContent)
	if err != nil {
		return nil, err
	}
	if !member.ManagesSubteams() {
		return nil, Forbidden("仅公司所有者和管理员可查看全部小组")
	}
	includeBudget := false
	if member.Role == model.TeamOwner {
		includeBudget, err = s.FeatureEnabled(FeatureCredits)
		if err != nil {
			return nil, err
		}
	}
	return s.repo.CompanyGroups(id, includeBudget)
}

func (s *Service) ChangeTeamMember(actorID, teamID, membershipID, action string) error {
	return s.repo.Transaction(func(tx *repository.Repository) error {
		team, err := tx.LockTeam(teamID)
		if err != nil {
			return teamNotFound(err)
		}
		if team.Status != model.TeamActive {
			return Forbidden("空间已停用")
		}
		scope := teamID
		if team.ParentID != "" {
			scope = team.ParentID
		}
		actor, err := teamMemberAccess(tx, actorID, scope, teamContent)
		if err != nil {
			return err
		}
		if !actor.ManagesSubteams() {
			return Forbidden("没有成员管理权限")
		}
		target, err := tx.ActiveTeamMemberByID(teamID, membershipID)
		if err != nil {
			return teamNotFound(err)
		}
		if action == "leader" || action == "owner" || action == "promote" || action == "grant" {
			if _, err = teamMemberAccess(tx, target.UserID, teamID, teamContent); err != nil {
				return err
			}
		}
		switch action {
		case "owner":
			if actor.Role != model.TeamOwner || team.ParentID != "" || actor.UserID != team.OwnerUserID || target.Role == model.TeamOwner {
				return Forbidden("只能将当前空间转让给其他成员")
			}
			if err = tx.RevokeIssuedTeamInvites(teamID, actor.UserID, true); err != nil {
				return err
			}
			actor.Role, actor.CanCreateTeam = model.TeamMember, false
			if err = tx.UpdateTeamMember(actor); err != nil {
				return err
			}
			if err = tx.ChangeTeamOwner(teamID, target.UserID); err != nil {
				return err
			}
			target.Role, target.CanCreateTeam = model.TeamOwner, false
		case "leader":
			if team.ParentID == "" || target.Role != model.TeamMember {
				return BadAuthRequest("请选择其他小组成员接任组长")
			}
			current, err := tx.TeamLeader(teamID)
			if err != nil {
				return teamNotFound(err)
			}
			if err = tx.RevokeIssuedTeamInvites(teamID, current.UserID, false); err != nil {
				return err
			}
			current.Role = model.TeamMember
			if err = tx.UpdateTeamMember(current); err != nil {
				return err
			}
			target.Role = model.TeamLeader
		case "promote", "demote":
			if team.ParentID != "" || actor.Role != model.TeamOwner || target.Role == model.TeamOwner {
				return Forbidden("仅公司所有者可任免管理员")
			}
			if action == "demote" && target.Role == model.TeamAdmin {
				if err = tx.RevokeIssuedTeamInvites(teamID, target.UserID, true); err != nil {
					return err
				}
			}
			target.Role, target.CanCreateTeam = model.TeamMember, false
			if action == "promote" {
				target.Role = model.TeamAdmin
			}
		case "grant", "revoke":
			if team.ParentID != "" || target.Role != model.TeamMember {
				return BadAuthRequest("请选择公司的普通成员")
			}
			target.CanCreateTeam = action == "grant"
		default:
			return BadAuthRequest("未知成员操作")
		}
		return tx.UpdateTeamMember(target)
	})
}
