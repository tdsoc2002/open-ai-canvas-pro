package model

import "time"

const (
	MediaArchived   = "archived"
	MediaSupplement = "supplement"
	MediaRepair     = "repair"
)

// 每个输出独立保留校验凭证和补交记录。来源只保存在任务加密检查点。
type TaskMediaOutput struct {
	TaskID          string `gorm:"primaryKey;size:36"`
	OutputIndex     int    `gorm:"primaryKey;autoIncrement:false"`
	UserID          string
	Kind            string
	ResourceID      string `gorm:"index"`
	Digest          string
	Size            int64
	State           string `gorm:"index:idx_media_output_due,priority:1"`
	SourceExpiresAt *time.Time
	NextAttemptAt   *time.Time `gorm:"index:idx_media_output_due,priority:2"`
	Attempts        int
	LeaseOwner      string
	LeaseExpiresAt  *time.Time
	Reason          string
	StagedName      string
	ComplimentaryAt *time.Time
	CreatedAt       time.Time
	UpdatedAt       time.Time
}
