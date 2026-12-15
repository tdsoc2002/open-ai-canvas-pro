package app

import (
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func teamError(status int, reason ErrorReason, message string) *AppError {
	err := NewAppError(status, message)
	err.Reason = reason
	return err
}

func teamNotFound(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("空间内容不存在或不可访问")
	}
	return err
}

type teamPermission int

const (
	teamContent teamPermission = iota
	teamRoster
	teamPeople
	teamAssets
	teamOwnership
)

func teamMemberAccess(repo *repository.Repository, userID, teamID string, permission teamPermission) (*model.TeamMembership, error) {
	member, err := repo.TeamMembershipForUser(teamID, userID)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	if err == nil {
		switch permission {
		case teamContent, teamRoster:
			return member, nil
		case teamPeople:
			if member.ManagesSubteams() || member.Role == model.TeamLeader {
				return member, nil
			}
		case teamAssets:
			if member.ManagesAssets() {
				return member, nil
			}
		case teamOwnership:
			if member.Role == model.TeamOwner {
				return member, nil
			}
		}
	}
	// 公司管理人员可以维护小组名册，但不因此取得该小组的创作身份。
	if permission == teamPeople || permission == teamRoster {
		team, e := repo.ActiveTeam(teamID)
		if e != nil {
			return nil, teamNotFound(e)
		}
		if team.ParentID != "" {
			parent, e := repo.TeamMembershipForUser(team.ParentID, userID)
			if e == nil && parent.ManagesSubteams() {
				return parent, nil
			}
			if e != nil && !errors.Is(e, gorm.ErrRecordNotFound) {
				return nil, e
			}
		}
	}
	if err == nil {
		return nil, teamError(403, "team_owner_required", "当前角色没有此操作权限")
	}
	return nil, teamError(403, "team_access_denied", "你没有访问该空间的权限")
}

func (s *Service) requireTeamMember(userID, teamID string, permission teamPermission) (*model.TeamMembership, error) {
	return teamMemberAccess(s.repo, userID, teamID, permission)
}

func (s *Service) WorkspaceContentKey(actorID, teamID string) (string, error) {
	owner, _, err := s.WorkspaceContent(actorID, teamID)
	return owner, err
}

func (s *Service) WorkspaceContent(actorID, teamID string) (string, *model.TeamMembership, error) {
	if teamID == "" {
		return actorID, nil, nil
	}
	member, err := s.requireTeamMember(actorID, teamID, teamContent)
	if err != nil {
		return "", nil, err
	}
	return model.TeamContentKey(teamID), member, nil
}

func (s *Service) withTeamWrite(userID, teamID string, permission teamPermission, write func(*repository.Repository, *model.TeamMembership) error) error {
	return s.repo.Transaction(func(tx *repository.Repository) error {
		team, err := tx.LockTeam(teamID)
		if err != nil {
			return teamNotFound(err)
		}
		if team.Status != model.TeamActive {
			return Forbidden("空间已停用")
		}
		member, err := teamMemberAccess(tx, userID, teamID, permission)
		if err != nil {
			return err
		}
		return write(tx, member)
	})
}

func (s *Service) ListMyTeams(userID string) ([]repository.TeamSummary, error) {
	return s.repo.TeamsForUser(userID)
}

func (s *Service) GetTeam(userID, teamID string) (*repository.TeamSummary, error) {
	team, err := s.repo.TeamForUser(teamID, userID)
	return team, teamNotFound(err)
}

func (s *Service) CreateTeam(userID, name string) (*repository.TeamSummary, error) {
	return s.createTeamSpace(userID, name, "", userID)
}

func (s *Service) CreateTeamGroup(userID, parentID, name, leaderID string) (*repository.TeamSummary, error) {
	if parentID == "" {
		return nil, BadAuthRequest("请选择所属公司")
	}
	if leaderID == "" {
		leaderID = userID
	}
	return s.createTeamSpace(userID, name, parentID, leaderID)
}

func parseTeamName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 80 {
		return "", BadAuthRequest("名称须为 1–80 个字符")
	}
	return name, nil
}

func (s *Service) RenameTeam(actor, id, name string) error {
	name, err := parseTeamName(name)
	if err != nil {
		return err
	}
	return s.withTeamWrite(actor, id, teamPeople, func(tx *repository.Repository, _ *model.TeamMembership) error {
		return tx.RenameTeam(id, name)
	})
}

func (s *Service) createTeamSpace(userID, name, parentID, leaderID string) (*repository.TeamSummary, error) {
	name, err := parseTeamName(name)
	if err != nil {
		return nil, err
	}
	team := model.Team{ID: newID(), Name: name, Type: model.SpaceTeam, CreatedBy: userID, OwnerUserID: userID, ParentID: parentID, Status: model.TeamActive}
	member := model.TeamMembership{ID: newID(), TeamID: team.ID, UserID: userID, Role: model.TeamOwner, Status: model.TeamActive}
	var parentName string
	err = s.repo.Transaction(func(tx *repository.Repository) error {
		if parentID != "" {
			parent, err := tx.LockTeam(parentID)
			if err != nil {
				return teamNotFound(err)
			}
			if parent.ParentID != "" {
				return BadAuthRequest("只能在公司下创建小组")
			}
			creator, err := teamMemberAccess(tx, userID, parentID, teamContent)
			if err != nil {
				return err
			}
			if !creator.ManagesSubteams() && (!creator.CanCreateTeam || leaderID != userID) {
				return Forbidden("没有创建小组或指定其他组长的权限")
			}
			if leaderID != userID {
				if _, err = teamMemberAccess(tx, leaderID, parentID, teamContent); err != nil {
					return err
				}
			}
			team.OwnerUserID = ""
			member.UserID, member.Role = leaderID, model.TeamLeader
			parentName = parent.Name
		}
		user, err := tx.User(userID)
		if err != nil {
			return teamNotFound(err)
		}
		if user.Status != model.UserStatusActive {
			return Forbidden("账号状态不允许创建公司或小组")
		}
		if err = tx.AddTeam(&team); err != nil {
			return err
		}
		if err = tx.AddTeamMembership(&member); err != nil {
			return err
		}
		return tx.OpenTeamWallets(team.ID, member.ID, true)
	})
	if err != nil {
		return nil, err
	}
	summary := &repository.TeamSummary{Team: team, ParentName: parentName}
	if userID == member.UserID {
		summary.MembershipID, summary.Role = member.ID, member.Role
	}
	return summary, nil
}

func (s *Service) TeamMembers(userID, teamID string) ([]repository.TeamMemberView, error) {
	actor, err := s.requireTeamMember(userID, teamID, teamRoster)
	if err != nil {
		return nil, err
	}
	rows, err := s.repo.ListTeamMembers(teamID)
	if err == nil && actor.TeamID == teamID && actor.ManagesSubteams() {
		err = s.repo.MemberSubteams(teamID, rows)
	}
	return rows, err
}

func (s *Service) SearchTeamCandidates(userID, teamID, query string) ([]repository.TeamInviteCandidate, error) {
	if _, err := s.requireTeamMember(userID, teamID, teamPeople); err != nil {
		return nil, err
	}
	query = strings.TrimSpace(query)
	if query == "" || utf8.RuneCountInString(query) > 80 {
		return nil, BadAuthRequest("请输入账号或名称（最多 80 个字符）")
	}
	return s.repo.TeamCandidates(teamID, userID, query, time.Now())
}

func (s *Service) InviteTeamUser(userID, teamID, inviteeID string) (*repository.TeamInvitationView, error) {
	inviteeID = strings.TrimSpace(inviteeID)
	if inviteeID == "" || len(inviteeID) > 36 || userID == inviteeID {
		return nil, BadAuthRequest("请选择其他平台账号")
	}
	var result *repository.TeamInvitationView
	err := s.withTeamWrite(userID, teamID, teamPeople, func(tx *repository.Repository, _ *model.TeamMembership) error {
		eligible, err := tx.TeamInviteeEligible(teamID, inviteeID)
		if err != nil {
			return err
		}
		if !eligible {
			return teamError(409, "team_invitee_ineligible", "请选择有效账号。加入小组前，对方需先加入所属公司。")
		}
		if _, err = tx.TeamMembershipForUser(teamID, inviteeID); err == nil {
			return teamError(409, "team_already_member", "该用户已是当前空间的成员")
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := time.Now()
		if err = tx.ExpireTeamInvites(teamID, inviteeID, now); err != nil {
			return err
		}
		result, err = tx.PendingTeamInvitation(teamID, inviteeID)
		if err == nil {
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		invite := model.TeamInvitation{ID: newID(), TeamID: teamID, InviterUserID: userID, InviteeUserID: inviteeID, Status: model.InvitationPending, ExpiresAt: now.Add(7 * 24 * time.Hour)}
		if err = tx.AddTeamInvitation(&invite); err != nil {
			return err
		}
		result, err = tx.InvitationForTeam(teamID, invite.ID)
		return err
	})
	return result, err
}

func (s *Service) TeamInvitations(userID, teamID string) ([]repository.TeamInvitationView, error) {
	if _, err := s.requireTeamMember(userID, teamID, teamPeople); err != nil {
		return nil, err
	}
	rows, err := s.repo.InvitationsForTeam(teamID)
	now := time.Now()
	for i := range rows {
		if rows[i].Status == model.InvitationPending && !rows[i].ExpiresAt.After(now) {
			rows[i].Status = model.InvitationExpired
		}
	}
	return rows, err
}

func (s *Service) MyTeamInvitations(userID string) ([]repository.TeamInvitationView, error) {
	return s.repo.InvitationsForRecipient(userID, time.Now())
}

func (s *Service) ResolveTeamInvitation(userID, teamID, invitationID, decision string) (*repository.TeamInvitationView, error) {
	switch decision {
	case model.InvitationAccepted, model.InvitationRejected:
		invite, err := s.repo.InvitationForRecipient(invitationID, userID)
		if err != nil {
			return nil, teamNotFound(err)
		}
		teamID = invite.TeamID
	case model.InvitationRevoked:
	default:
		return nil, BadAuthRequest("邀请操作无效")
	}
	var result *repository.TeamInvitationView
	err := s.repo.Transaction(func(tx *repository.Repository) error {
		team, err := tx.LockTeam(teamID)
		if err != nil {
			return teamNotFound(err)
		}
		if decision == model.InvitationRevoked {
			if _, err = teamMemberAccess(tx, userID, teamID, teamPeople); err != nil {
				return err
			}
		}
		result, err = tx.InvitationForTeam(teamID, invitationID)
		if err != nil {
			return teamNotFound(err)
		}
		if decision != model.InvitationRevoked && result.InviteeUserID != userID {
			return NotFound("邀请不存在")
		}
		if result.Status == decision {
			return nil
		}
		now := time.Now()
		if result.Status == model.InvitationExpired || (result.Status == model.InvitationPending && !result.ExpiresAt.After(now)) {
			return teamError(409, "team_invitation_expired", "邀请已过期")
		}
		if result.Status != model.InvitationPending {
			return teamError(409, "team_invitation_resolved", "邀请已处理或已撤回")
		}
		if decision == model.InvitationAccepted {
			if _, err = teamMemberAccess(tx, result.InviterUserID, teamID, teamPeople); err != nil {
				return err
			}
			if err = checkTeamJoin(tx, team, userID); err != nil {
				return err
			}
			if err = joinTeam(tx, teamID, userID); err != nil {
				return err
			}
		}
		if err = tx.ResolveTeamInvitation(invitationID, decision, now); err != nil {
			return err
		}
		result.Status = decision
		result.RespondedAt = &now
		return nil
	})
	return result, err
}

func (s *Service) EndTeamMembership(userID, teamID, targetID string, self bool) error {
	permission := teamPeople
	if self {
		permission = teamContent
	}
	return s.withTeamWrite(userID, teamID, permission, func(tx *repository.Repository, actor *model.TeamMembership) error {
		target := actor
		if !self {
			var err error
			target, err = tx.ActiveTeamMemberByID(teamID, targetID)
			if err != nil {
				return teamNotFound(err)
			}
		}
		if target.Role == model.TeamOwner {
			return teamError(409, "team_owner_cannot_leave", "公司所有者不能退出或被移除")
		}
		if target.Role == model.TeamLeader {
			return teamError(409, "team_handover_required", "请先交接组长职务")
		}
		if !self && target.Role == model.TeamAdmin && actor.Role != model.TeamOwner {
			return Forbidden("仅所有者可移除管理员")
		}
		groups, err := tx.GroupsForDepartingMember(teamID, target.UserID)
		if err != nil {
			return err
		}
		now := time.Now()
		for _, group := range groups {
			if group.Role == model.TeamLeader {
				return teamError(409, "team_handover_required", "请先交接所负责的小组，再退出公司")
			}
		}
		if target.Role == model.TeamAdmin {
			if err := tx.RevokeIssuedTeamInvites(teamID, target.UserID, true); err != nil {
				return err
			}
		}
		if err := tx.RevokeGroupInvitations(teamID, target.UserID, now); err != nil {
			return err
		}
		for _, membership := range append(groups, *target) {
			if err := tx.ReclaimDepartingTeamMember(membership.TeamID, membership.ID, userID); err != nil {
				return err
			}
			if err := tx.EndTeamMembership(membership.TeamID, membership.ID, now); err != nil {
				return err
			}
		}
		return nil
	})
}
