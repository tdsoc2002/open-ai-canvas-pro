package repository

import (
	"errors"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func (r *Repository) CanvasDeliveryStatus(userID, taskID string) (*model.CanvasDeliveryStatus, error) {
	var job model.CanvasTaskDelivery
	err := r.db.Select("state", "reason", "revision").Where("user_id = ? AND task_id = ?", userID, taskID).Take(&job).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &model.CanvasDeliveryStatus{State: job.State, Reason: job.Reason, Revision: job.Revision}, nil
}

func (r *Repository) QueueCanvasTaskDelivery(job *model.CanvasTaskDelivery) error {
	return r.db.Create(job).Error
}

func (r *Repository) DueCanvasTaskDeliveries(now time.Time, limit int) ([]model.CanvasTaskDelivery, error) {
	var jobs []model.CanvasTaskDelivery
	err := r.db.Where("state = ? AND next_attempt_at <= ?", model.CanvasDeliveryPending, now).
		Order("next_attempt_at, task_id").Limit(limit).Find(&jobs).Error
	return jobs, err
}

// 领取后进程退出，过期的行仍会被扫描。尝试序号防止迟到的 worker 改写后一次处理结果。
func (r *Repository) ClaimCanvasTaskDelivery(job *model.CanvasTaskDelivery, now, until time.Time) (bool, error) {
	result := r.db.Model(&model.CanvasTaskDelivery{}).
		Where("task_id = ? AND state = ? AND attempts = ? AND next_attempt_at <= ?", job.TaskID, model.CanvasDeliveryPending, job.Attempts, now).
		Updates(map[string]any{"next_attempt_at": until, "attempts": gorm.Expr("attempts + 1")})
	if result.Error != nil || result.RowsAffected == 0 {
		return false, result.Error
	}
	job.Attempts++
	return true, nil
}

func (r *Repository) FinishCanvasTaskDelivery(job model.CanvasTaskDelivery) error {
	return r.db.Model(&model.CanvasTaskDelivery{}).
		Where("task_id = ? AND state = ? AND attempts = ?", job.TaskID, model.CanvasDeliveryPending, job.Attempts).
		Updates(map[string]any{"state": job.State, "reason": job.Reason, "revision": job.Revision, "next_attempt_at": job.NextAttemptAt}).Error
}
