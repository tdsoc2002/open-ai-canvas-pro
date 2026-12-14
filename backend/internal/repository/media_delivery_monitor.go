package repository

import (
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

type MediaDeliveryIssue struct {
	TaskID        string     `json:"taskId"`
	Phase         string     `json:"phase"`
	State         string     `json:"state"`
	Reason        string     `json:"reason"`
	Attempts      int        `json:"attempts"`
	UpdatedAt     time.Time  `json:"updatedAt"`
	NextAttemptAt *time.Time `json:"nextAttemptAt,omitempty"`
}
type MediaDeliveryMonitor struct {
	Items  []MediaDeliveryIssue `json:"items" gorm:"-"`
	Total  int64                `json:"total"`
	Alerts int64                `json:"alerts"`
}

// 监控使用白名单字段，不读取画布内容、上游地址和恢复密文。
func (r *Repository) MediaDeliveryMonitor(now time.Time, limit, offset int) (*MediaDeliveryMonitor, error) {
	canvas := r.db.Model(&model.CanvasTaskDelivery{}).
		Select("task_id, 'canvas' AS phase, state, reason, attempts, updated_at, next_attempt_at, created_at").
		Where("state <> ?", model.CanvasDeliveryConfirmed)
	archive := r.db.Model(&model.Task{}).
		Select("id AS task_id, 'archive' AS phase, status AS state, media_stage AS reason, attempts, updated_at, next_poll_at AS next_attempt_at, created_at").
		Where("type IN ? AND project_id <> '' AND status IN ? AND media_stage NOT IN ('','partial') AND COALESCE(media_recovery_json,'') <> ''", []string{"canvas_image", "canvas_video", "canvas_audio"}, []model.TaskStatus{model.TaskStatusFailed, model.TaskStatusRunning, model.TaskStatusQueued})
	// 独立展示无法直接重投的异常，避免把普通上游失败误判为归档丢失。
	issues := r.db.Model(&model.Task{}).
		Select("id AS task_id, 'integrity' AS phase, 'unavailable' AS state, CASE WHEN status='succeeded' THEN 'original_unreadable' ELSE 'checkpoint_missing' END AS reason, attempts, updated_at, next_poll_at AS next_attempt_at, created_at").
		Where("type IN ? AND project_id <> ''", []string{"canvas_image", "canvas_video", "canvas_audio"}).
		Where("(status = ? AND media_stage = ? AND NOT EXISTS (SELECT 1 FROM task_media_outputs o WHERE o.task_id=tasks.id AND o.state='repair')) OR (COALESCE(media_recovery_json,'')='' AND ((status = ? AND stage = ?) OR (status IN ? AND media_stage = ?)))", model.TaskStatusSucceeded, "original_unreadable", model.TaskStatusFailed, "任务结果保存失败", []model.TaskStatus{model.TaskStatusRunning, model.TaskStatusQueued}, "checkpoint_missing")
	// 同一任务展示最需要处理的一项，直接选择时间列以保留 SQLite 时间类型。
	originals := r.db.Model(&model.TaskMediaOutput{}).
		Select("task_id, 'original' AS phase, CASE WHEN next_attempt_at IS NULL THEN 'failed' ELSE 'pending' END AS state, CASE WHEN state='repair' THEN 'original_unreadable' ELSE 'supplement' END AS reason, attempts, updated_at, next_attempt_at, created_at").
		Where("state IN ?", []string{model.MediaSupplement, model.MediaRepair}).
		Where("output_index=(SELECT o.output_index FROM task_media_outputs o WHERE o.task_id=task_media_outputs.task_id AND o.state IN ('supplement','repair') ORDER BY (o.next_attempt_at IS NULL) DESC, (o.state='repair') DESC, o.attempts DESC, o.output_index LIMIT 1)")
	rows := r.db.Table("(? UNION ALL ? UNION ALL ? UNION ALL ?) AS backlog", canvas, archive, issues, originals).Session(&gorm.Session{})
	alert := "state IN ('failed','recoverable','unavailable') OR (phase='original' AND reason='original_unreadable') OR (phase='canvas' AND attempts>=5) OR created_at < ?"
	cutoff := now.Add(-time.Hour)
	var page MediaDeliveryMonitor
	if err := rows.Select("COUNT(*) AS total, COUNT(CASE WHEN "+alert+" THEN 1 END) AS alerts", cutoff).Scan(&page).Error; err != nil {
		return nil, err
	}
	page.Items = []MediaDeliveryIssue{}
	err := rows.Select("task_id, phase, state, reason, attempts, updated_at, next_attempt_at, CASE WHEN "+alert+" THEN 1 ELSE 0 END AS priority", cutoff).
		Order("priority DESC, updated_at DESC, task_id").Limit(limit).Offset(offset).Scan(&page.Items).Error
	return &page, err
}

func (r *Repository) RetryCanvasDelivery(taskID, owner string) error {
	result := r.db.Model(&model.CanvasTaskDelivery{}).Where("task_id = ? AND user_id = ? AND state IN ?", taskID, owner, []string{model.CanvasDeliveryRecoverable, model.CanvasDeliveryUnavailable}).
		Updates(map[string]any{"state": model.CanvasDeliveryPending, "reason": "", "next_attempt_at": time.Now()})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}

func (r *Repository) MediaAuditBatch(after string, limit int) ([]model.Task, error) {
	var rows []model.Task
	err := r.db.Select("id", "user_id", "type", "status", "billing_order_id", "media_stage", "result_json", "media_recovery_json").
		Where("id > ? AND project_id <> '' AND type IN ?", after, []string{"canvas_image", "canvas_video", "canvas_audio"}).
		Where(`(status = ? AND media_stage IN ?) OR (status = ? AND (media_stage='partial' OR EXISTS (
			SELECT 1 FROM task_media_outputs o WHERE o.task_id=tasks.id AND o.user_id=tasks.user_id AND o.resource_id<>''
		)))`, model.TaskStatusSucceeded, []string{"completed", "original_unreadable"}, model.TaskStatusFailed).
		Order("id").Limit(limit).Find(&rows).Error
	return rows, err
}

// 巡检只更新可读性，不改变任务终态、画布版本、业务时间或结算。
func (r *Repository) SetMediaAvailability(task model.Task, stage string) error {
	return r.db.Model(&model.Task{}).Where("id = ? AND user_id = ? AND status = ? AND media_stage = ? AND result_json = ?", task.ID, task.UserID, model.TaskStatusSucceeded, task.MediaStage, task.ResultJSON).UpdateColumn("media_stage", stage).Error
}

func (r *Repository) MarkMissingMediaCheckpoint(task *model.Task) error {
	return taskLeaseWriter(r.db.Model(&model.Task{}), task.LeaseOwner).Where("id = ? AND status = ? AND route_run = ? AND COALESCE(media_recovery_json,'')=''", task.ID, model.TaskStatusRunning, task.RouteRun).UpdateColumn("media_stage", "checkpoint_missing").Error
}

func (r *Repository) RecentMediaForAudit(since time.Time, limit int) ([]model.Task, error) {
	var rows []model.Task
	err := r.db.Select("id", "user_id", "type", "status", "media_stage", "result_json").
		Where("completed_at>=? AND project_id<>'' AND type IN ? AND status=? AND media_stage='completed'", since, []string{"canvas_image", "canvas_video", "canvas_audio"}, model.TaskStatusSucceeded).
		Order("completed_at DESC,id").Limit(limit).Find(&rows).Error
	return rows, err
}

func (r *Repository) UnavailableMediaForAudit(after string, limit int) ([]model.Task, error) {
	var rows []model.Task
	err := r.db.Select("id", "user_id", "type", "status", "media_stage", "result_json", "media_recovery_json").
		Where("id>? AND project_id<>'' AND type IN ? AND status=? AND media_stage='original_unreadable'", after, []string{"canvas_image", "canvas_video", "canvas_audio"}, model.TaskStatusSucceeded).
		Order("id").Limit(limit).Find(&rows).Error
	return rows, err
}
