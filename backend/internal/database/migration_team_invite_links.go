package database

import (
	"errors"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func migrateTeamInviteLinks(tx *gorm.DB) error {
	m := tx.Migrator()
	code := &model.TeamInviteCode{}
	// 新建库已通过团队基础迁移创建当前结构。
	if !m.HasTable(code) {
		return tx.AutoMigrate(code)
	}
	// SQLite 的 HasColumn 按建表语句模糊匹配，旧表的 team_id 也会命中 id。
	columns, err := m.ColumnTypes(code)
	if err != nil {
		return err
	}
	for _, column := range columns {
		if column.Name() == "id" {
			return tx.AutoMigrate(code)
		}
	}
	if err := m.RenameTable("team_invite_codes", "team_invite_codes_v120"); err != nil {
		return err
	}
	if tx.Dialector.Name() == "postgres" {
		if err := tx.Exec("ALTER TABLE team_invite_codes_v120 RENAME CONSTRAINT team_invite_codes_pkey TO team_invite_codes_v120_pkey").Error; err != nil {
			return err
		}
	}
	if err := m.CreateTable(code); err != nil {
		return err
	}
	// 旧表每个空间仅一条记录，沿用原主键作为邀请 ID。旧码只有摘要，无法补出密文或签发时间。
	if err := tx.Exec(`INSERT INTO team_invite_codes (id, team_id, digest, issuer_id, expires_at)
		SELECT team_id, team_id, digest, issuer_id, expires_at FROM team_invite_codes_v120`).Error; err != nil {
		return err
	}
	var missing int64
	if err := tx.Raw(`SELECT COUNT(*) FROM team_invite_codes_v120 old
		LEFT JOIN team_invite_codes n ON n.team_id = old.team_id AND n.digest = old.digest
			AND n.issuer_id = old.issuer_id AND n.expires_at = old.expires_at
		WHERE n.id IS NULL`).Scan(&missing).Error; err != nil {
		return err
	}
	if missing != 0 {
		return errors.New("旧邀请码迁移核对不一致")
	}
	return m.DropTable("team_invite_codes_v120")
}
