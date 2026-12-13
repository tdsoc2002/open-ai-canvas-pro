package repository

import (
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func (r *Repository) ActiveTeam(id string) (*model.Team, error) {
	var team model.Team
	err := r.db.Where("id = ? AND status = ?", id, model.TeamActive).Take(&team).Error
	return &team, err
}

func (r *Repository) UpdateTeamMember(m *model.TeamMembership) error {
	result := r.db.Model(&model.TeamMembership{}).Where("team_id = ? AND id = ? AND status = ?", m.TeamID, m.ID, model.TeamActive).
		Updates(map[string]any{"role": m.Role, "can_create_team": m.CanCreateTeam})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) RenameTeam(id, name string) error {
	return r.db.Model(&model.Team{}).Where("id = ?", id).Update("name", name).Error
}

func (r *Repository) ChangeTeamOwner(teamID, owner string) error {
	return r.db.Model(&model.Team{}).Where("id = ?", teamID).Update("owner_user_id", owner).Error
}

func (r *Repository) TeamLeader(teamID string) (*model.TeamMembership, error) {
	var m model.TeamMembership
	err := r.db.Where("team_id = ? AND role = ? AND status = ?", teamID, model.TeamLeader, model.TeamActive).Take(&m).Error
	return &m, err
}

func (r *Repository) MemberSubteams(parentID string, members []TeamMemberView) error {
	var rows []struct{ UserID, TeamID, Name string }
	err := r.db.Table("team_memberships AS m").Select("m.user_id, m.team_id, t.name").Joins("JOIN teams AS t ON t.id = m.team_id").
		Where("t.parent_id = ? AND m.status = ? AND t.status = ?", parentID, model.TeamActive, model.TeamActive).Order("t.name").Scan(&rows).Error
	if err != nil {
		return err
	}
	byUser := make(map[string]*TeamMemberView, len(members))
	for i := range members {
		byUser[members[i].UserID] = &members[i]
	}
	for _, row := range rows {
		if member := byUser[row.UserID]; member != nil {
			member.Groups = append(member.Groups, row.Name)
			member.GroupIDs = append(member.GroupIDs, row.TeamID)
		}
	}
	return nil
}

type CompanyGroup struct {
	model.Team
	LeaderName                string `json:"leaderName"`
	MemberCount               int64  `json:"memberCount"`
	PoolAvailableMicrocredits *int64 `json:"poolAvailableMicrocredits,omitempty"`
}

func (r *Repository) CompanyGroups(parentID string, includeBudget bool) ([]CompanyGroup, error) {
	rows := []CompanyGroup{}
	columns := `t.*, COALESCE(NULLIF(u.display_name, ''), u.username) AS leader_name,
		(SELECT COUNT(*) FROM team_memberships m WHERE m.team_id = t.id AND m.status = ?) AS member_count`
	query := r.db.Table("teams AS t").
		Joins("LEFT JOIN team_memberships leader ON leader.team_id = t.id AND leader.status = ? AND leader.role = ?", model.TeamActive, model.TeamLeader).
		Joins("LEFT JOIN users u ON u.id = leader.user_id").
		Where("t.parent_id = ? AND t.status = ?", parentID, model.TeamActive)
	if includeBudget {
		columns += ", pool.available_microcredits AS pool_available_microcredits"
		query = query.Joins("LEFT JOIN credit_accounts pool ON pool.id = (? || t.id) AND pool.team_id = t.id", model.TeamPoolCreditAccountID(""))
	}
	err := query.Select(columns, model.TeamActive).Order("t.created_at DESC, t.id").Scan(&rows).Error
	return rows, err
}

func (r *Repository) ChildTeams(parentID string) ([]model.Team, error) {
	teams := []model.Team{}
	err := r.db.Where("parent_id = ? AND status = ?", parentID, model.TeamActive).Order("created_at, id").Find(&teams).Error
	return teams, err
}
