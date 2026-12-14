package repository

import (
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"yingce/backend/internal/model"
)

// The existing task lease fences every checkpoint write, including after cancellation.
func (r *Repository) SaveTaskMediaCheckpoint(task *model.Task, encrypted, stage, providerRequestID string, registered ...string) error {
	status := model.TaskStatusRunning
	if task.Status == model.TaskStatusFailed && strings.HasPrefix(task.LeaseOwner, "manual-recovery:") {
		status = model.TaskStatusFailed
	}
	values := map[string]any{"media_recovery_json": encrypted, "media_stage": stage, "stage": "作品已生成，正在保存", "updated_at": time.Now()}
	if providerRequestID != "" {
		values["provider_request_id"] = gorm.Expr("COALESCE(NULLIF(provider_request_id, ''), ?)", providerRequestID)
	}
	write := func(tx *gorm.DB) error {
		result := taskLeaseWriter(tx.Model(&model.Task{}), task.LeaseOwner).
			Where("id = ? AND user_id = ? AND status = ? AND route_run = ?", task.ID, task.UserID, status, task.RouteRun).
			Updates(values)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrTaskStateConflict
		}
		if len(registered) == 0 {
			return nil
		}
		// 与清理事务锁住同一资源。只有引用与检查点一起提交后，调用方才能释放暂存副本。
		query := tx.Model(&model.Resource{}).Where("user_id = ? AND status = ? AND id IN ?", task.UserID, model.ResourceStatusReady, registered).Order("id")
		if r.Dialect() == "postgres" {
			query = query.Clauses(clause.Locking{Strength: "UPDATE"})
		}
		var ids []string
		if err := query.Pluck("id", &ids).Error; err != nil {
			return err
		}
		if len(ids) != len(registered) {
			return ErrResourceCleanupSetChanged
		}
		refs := make([]model.TaskResourceReference, 0, len(ids))
		for _, id := range ids {
			refs = append(refs, model.TaskResourceReference{TaskID: task.ID, ResourceID: id, Role: model.TaskResourceRecovery})
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&refs).Error
	}
	var err error
	if len(registered) == 0 {
		err = write(r.db)
	} else {
		err = r.db.Transaction(write)
	}
	if err != nil {
		return err
	}
	task.MediaRecoveryJSON, task.MediaStage = encrypted, stage
	if task.ProviderRequestID == "" {
		task.ProviderRequestID = providerRequestID
	}
	return nil
}

func (r *Repository) LockMediaOrder(id string) (*model.BillingOrder, error) {
	var order model.BillingOrder
	err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).Take(&order, "id=?", id).Error
	return &order, err
}

// 调用方事务内校验该原件的登记仍属于当前执行轮次。
func (r *Repository) CheckMediaRegistrationLease(task *model.Task) error {
	query := taskLeaseWriter(r.db.Model(&model.Task{}), task.LeaseOwner).Where("id = ? AND user_id = ? AND status = ? AND route_run = ? AND media_recovery_json = ?", task.ID, task.UserID, task.Status, task.RouteRun, task.MediaRecoveryJSON).Where("billing_order_id = ?", task.BillingOrderID)
	if r.Dialect() == "postgres" {
		query = query.Clauses(clause.Locking{Strength: "UPDATE"})
	}
	row := query.Limit(1).Pluck("id", &[]string{})
	if row.Error != nil {
		return row.Error
	}
	if row.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}

// Manual recovery requeues the same task and order, never a new generation.
func (r *Repository) RequeueTaskMediaRecovery(task *model.Task, encrypted string) error {
	now := time.Now()
	result := r.db.Model(&model.Task{}).
		Where("id = ? AND user_id = ? AND status = ? AND COALESCE(media_stage,'') <> 'partial' AND media_recovery_json = ? AND (lease_expires_at IS NULL OR lease_expires_at <= ?)", task.ID, task.UserID, model.TaskStatusFailed, task.MediaRecoveryJSON, now).
		Where("COALESCE(billing_order_id, '') = ?", task.BillingOrderID).
		Updates(map[string]any{"status": model.TaskStatusQueued, "stage": "等待恢复作品保存", "error": "", "completed_at": nil, "next_poll_at": nil, "lease_owner": "", "lease_expires_at": nil, "media_recovery_json": encrypted, "updated_at": now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}

// TasksWithPendingMediaCheckpoint 返回作品尚未保存完成、仍可能需要暂存文件的任务。
// 只读取解析检查点需要的列。
func (r *Repository) TasksWithPendingMediaCheckpoint(userID, afterID string, limit int) ([]model.Task, error) {
	var tasks []model.Task
	if limit <= 0 || limit > 1000 {
		limit = 500
	}
	query := r.db.Select("id", "user_id", "media_recovery_json").
		Where("COALESCE(media_recovery_json, '') <> '' AND status IN ?", []model.TaskStatus{model.TaskStatusQueued, model.TaskStatusRunning, model.TaskStatusFailed})
	if userID != "" {
		query = query.Where("user_id = ?", userID)
	}
	if afterID != "" {
		query = query.Where("id > ?", afterID)
	}
	err := query.Order("id ASC").Limit(limit).Find(&tasks).Error
	return tasks, err
}
