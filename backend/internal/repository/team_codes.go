package repository

import (
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

// 仅撤销原签发人的入口，保留其他管理人员发出的邀请和已经加入的成员。
func (r *Repository) RevokeIssuedTeamInvites(teamID, issuer string, includeChildren bool) error {
	scope := func(query *gorm.DB) *gorm.DB {
		if !includeChildren {
			return query.Where("team_id = ?", teamID)
		}
		// 组织角色变更时，仍由本人负责的团队有独立的邀请权限。
		led := r.db.Model(&model.TeamMembership{}).Select("team_id").
			Where("user_id = ? AND role = ? AND status = ?", issuer, model.TeamLeader, model.TeamActive)
		groups := r.db.Model(&model.Team{}).Select("id").Where("parent_id = ? AND id NOT IN (?)", teamID, led)
		return query.Where("(team_id = ? OR team_id IN (?))", teamID, groups)
	}
	if err := scope(r.db.Model(&model.TeamInvitation{})).Where("inviter_user_id = ? AND status = ?", issuer, model.InvitationPending).
		Updates(map[string]any{"status": model.InvitationRevoked, "responded_at": time.Now()}).Error; err != nil {
		return err
	}
	return scope(r.db.Model(&model.TeamInviteCode{})).Where("issuer_id = ?", issuer).Delete(&model.TeamInviteCode{}).Error
}

func (r *Repository) CreateTeamCode(code *model.TeamInviteCode) error {
	return r.db.Create(code).Error
}

func (r *Repository) RevokeTeamCode(teamID, id string) error {
	now := time.Now()
	result := r.db.Model(&model.TeamInviteCode{}).
		Where("team_id = ? AND id = ? AND revoked_at IS NULL AND expires_at > ?", teamID, id, now).
		Update("revoked_at", now)
	if result.Error == nil && result.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return result.Error
}

func (r *Repository) TeamCodeIssuers(teamID string) ([]string, error) {
	var ids []string
	err := r.db.Model(&model.TeamInviteCode{}).Where("team_id = ?", teamID).Distinct().Pluck("issuer_id", &ids).Error
	return ids, err
}

func (r *Repository) ListTeamCodes(teamID string, issuers []string, now time.Time, page, pageSize int) ([]model.TeamInviteCode, int64, error) {
	query := r.db.Model(&model.TeamInviteCode{}).Where("team_id = ? AND issuer_id IN ?", teamID, issuers)
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	if total == 0 || int64(page-1) > (total-1)/int64(pageSize) {
		return nil, total, nil
	}
	var rows []model.TeamInviteCode
	err := query.Clauses(clause.OrderBy{Expression: clause.Expr{
		SQL:  "CASE WHEN revoked_at IS NULL AND expires_at > ? THEN 0 ELSE 1 END, created_at DESC NULLS LAST, id DESC",
		Vars: []any{now},
	}}).Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error
	return rows, total, err
}

func (r *Repository) FindTeamCode(digest string) (*model.TeamInviteCode, error) {
	var row model.TeamInviteCode
	err := r.db.Where("digest = ? AND revoked_at IS NULL AND expires_at > ?", digest, time.Now()).Take(&row).Error
	return &row, err
}

func (r *Repository) AcceptPendingTeamInvites(teamID, userID string, now time.Time) error {
	return r.db.Model(&model.TeamInvitation{}).Where("team_id = ? AND invitee_user_id = ? AND status = ? AND expires_at > ?", teamID, userID, model.InvitationPending, now).
		Updates(map[string]any{"status": model.InvitationAccepted, "responded_at": now}).Error
}
