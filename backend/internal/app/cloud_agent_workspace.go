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
