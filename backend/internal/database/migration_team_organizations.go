package database

import (
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func migrateTeamOrganizations(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&model.Team{}, &model.TeamMembership{}, &model.TeamInviteCode{}); err != nil {
		return err
	}
	if err := tx.Exec(`UPDATE teams SET created_by = owner_user_id,
        type = CASE WHEN parent_id <> '' THEN 'team'
          WHEN id IN (SELECT parent_id FROM teams WHERE parent_id <> '') THEN 'organization'
          ELSE 'independent' END
        WHERE created_by = ''`).Error; err != nil {
		return err
	}
	if err := tx.Exec(`UPDATE team_memberships SET role = 'leader'
        WHERE status = 'active' AND role = 'owner' AND team_id IN (SELECT id FROM teams WHERE parent_id <> '')`).Error; err != nil {
		return err
	}
	return tx.Exec("UPDATE teams SET owner_user_id = '' WHERE parent_id <> ''").Error
}
