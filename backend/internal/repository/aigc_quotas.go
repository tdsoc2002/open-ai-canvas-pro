package repository

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

func (r *Repository) AigcQuotaSnapshots() ([]model.AigcQuotaSnapshot, error) {
	var rows []model.AigcQuotaSnapshot
	err := r.db.Order("channel_id ASC, quota_type ASC").Find(&rows).Error
	return rows, err
}

func (r *Repository) ReplaceAigcQuotaSnapshots(channelID string, rows []model.AigcQuotaSnapshot) error {
	return r.db.Transaction(func(tx *gorm.DB) error {
		types := make([]string, 0, len(rows))
		for _, row := range rows {
			row.ChannelID = channelID
			if err := upsertAigcQuotaSnapshot(tx, row); err != nil {
				return err
			}
			types = append(types, row.QuotaType)
		}
		return tx.Where("channel_id = ? AND quota_type NOT IN ?", channelID, types).Delete(&model.AigcQuotaSnapshot{}).Error
	})
}

func (r *Repository) RecordAigcQuotaFailure(channelID, code, message string) error {
	// 空类型只记录渠道级失败，首次查询失败也可展示，不覆盖上次成功的额度和时间。
	return upsertAigcQuotaSnapshot(r.db, model.AigcQuotaSnapshot{
		ChannelID: channelID, Status: "error", ErrorCode: code, ErrorMessage: message,
	})
}

func upsertAigcQuotaSnapshot(db *gorm.DB, row model.AigcQuotaSnapshot) error {
	if row.ID == "" {
		row.ID = uuid.NewString()
	}
	if row.UpdatedAt.IsZero() {
		row.UpdatedAt = time.Now()
	}
	return db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "channel_id"}, {Name: "quota_type"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"quota_limit", "usage", "remaining", "unit", "quota_period", "status", "error_code", "error_message", "updated_at",
		}),
	}).Create(&row).Error
}
