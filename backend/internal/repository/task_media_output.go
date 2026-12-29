package repository

import (
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"yingce/backend/internal/model"
)

func (r *Repository) SaveMediaOutputs(rows []model.TaskMediaOutput) error {
	if len(rows) == 0 {
		return nil
	}
	return r.db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "task_id"}, {Name: "output_index"}}, DoUpdates: clause.AssignmentColumns([]string{"state", "attempts", "reason", "digest", "size", "resource_id", "next_attempt_at", "source_expires_at", "updated_at"})}).Create(&rows).Error
}

func (r *Repository) IndexMediaOutputs(rows []model.TaskMediaOutput) error {
	if len(rows) == 0 {
		return nil
	}
	return r.db.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
}

func (r *Repository) OriginalDigest(owner, id string) (string, error) {
	var row model.TaskMediaOutput
	err := r.db.Select("digest").Where("user_id=? AND resource_id=? AND state IN ?", owner, id, []string{model.MediaArchived, model.MediaRepair}).Limit(1).Find(&row).Error
	return row.Digest, err
}

func (r *Repository) RequestOriginalRepair(user, id string) error {
	now := time.Now()
	return r.db.Model(&model.TaskMediaOutput{}).Where("user_id=? AND resource_id=? AND state=?", user, id, model.MediaArchived).
		Where("EXISTS (SELECT 1 FROM tasks WHERE tasks.id=task_media_outputs.task_id AND tasks.user_id=task_media_outputs.user_id AND tasks.status IN ?)", []model.TaskStatus{model.TaskStatusSucceeded, model.TaskStatusFailed}).
		Updates(map[string]any{"state": model.MediaRepair, "reason": "original_unreadable", "next_attempt_at": now, "attempts": 0}).Error
}

func (r *Repository) ConfirmOriginalReadable(taskID, id, digest string) error {
	return r.db.Model(&model.TaskMediaOutput{}).Where("task_id=? AND resource_id=? AND digest=? AND state=? AND (lease_expires_at IS NULL OR lease_expires_at<=?)", taskID, id, digest, model.MediaRepair, time.Now()).Updates(map[string]any{"state": model.MediaArchived, "next_attempt_at": nil, "lease_owner": "", "lease_expires_at": nil, "reason": "", "staged_name": ""}).Error
}

const MediaOutputLease = 20 * time.Minute

func (r *Repository) RenewMediaOutput(row *model.TaskMediaOutput) error {
	return r.writeLeasedOutput(row, map[string]any{"lease_expires_at": time.Now().Add(MediaOutputLease)})
}

func (r *Repository) ClaimMediaOutput(owner string, now time.Time) (*model.TaskMediaOutput, error) {
	return r.ClaimMediaOutputKind(owner, now, "")
}

func (r *Repository) ClaimMediaOutputKind(owner string, now time.Time, kind string) (*model.TaskMediaOutput, error) {
	var row model.TaskMediaOutput
	due := func() *gorm.DB {
		q := r.db.Model(&model.TaskMediaOutput{})
		if kind != "" {
			q = q.Where("kind=?", kind)
		}
		return q.Where("state IN ? AND next_attempt_at<=? AND (lease_expires_at IS NULL OR lease_expires_at<=?)", []string{model.MediaRepair, model.MediaSupplement}, now, now)
	}
	result := due().Order(clause.OrderBy{Expression: clause.Expr{SQL: "CASE WHEN source_expires_at > ? THEN 0 ELSE 1 END, CASE WHEN source_expires_at > ? THEN source_expires_at END, next_attempt_at, task_id, output_index", Vars: []any{now.UTC(), now.UTC()}}}).Limit(1).Find(&row)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	expires := now.Add(MediaOutputLease)
	result = due().Where("task_id=? AND output_index=? AND state=? AND attempts=?", row.TaskID, row.OutputIndex, row.State, row.Attempts).Updates(map[string]any{"lease_owner": owner, "lease_expires_at": expires, "attempts": row.Attempts + 1})
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	row.LeaseOwner, row.LeaseExpiresAt = owner, &expires
	row.Attempts++
	return &row, nil
}

func (r *Repository) writeLeasedOutput(row *model.TaskMediaOutput, values map[string]any) error {
	result := r.db.Model(&model.TaskMediaOutput{}).Where("task_id=? AND user_id=? AND output_index=? AND state=? AND lease_owner=? AND lease_expires_at>? AND attempts=?", row.TaskID, row.UserID, row.OutputIndex, row.State, row.LeaseOwner, time.Now(), row.Attempts).Updates(values)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}

func (r *Repository) DeferBusyMediaOutput(row *model.TaskMediaOutput) error {
	return r.writeLeasedOutput(row, map[string]any{"lease_owner": "", "lease_expires_at": nil, "attempts": row.Attempts - 1, "next_attempt_at": time.Now().Add(5 * time.Second)})
}

func (r *Repository) StageMediaOutput(row *model.TaskMediaOutput) error {
	return r.writeLeasedOutput(row, map[string]any{"staged_name": row.StagedName, "digest": row.Digest, "size": row.Size})
}

func (r *Repository) StagedMediaOutputs() ([]string, error) {
	var names []string
	err := r.db.Model(&model.TaskMediaOutput{}).Where("staged_name<>''").Pluck("staged_name", &names).Error
	return names, err
}

func (r *Repository) FinishMediaOutput(row *model.TaskMediaOutput, reason string, next *time.Time) error {
	updates := map[string]any{"lease_owner": "", "lease_expires_at": nil, "reason": reason, "next_attempt_at": next}
	if reason == "" {
		updates["state"] = model.MediaArchived
		updates["resource_id"] = row.ResourceID
		updates["staged_name"] = ""
		if row.State == model.MediaSupplement {
			updates["complimentary_at"] = time.Now()
		}
	}
	return r.writeLeasedOutput(row, updates)
}

func (r *Repository) WakeMediaOutputs(task *model.Task) error {
	result := r.db.Model(&model.TaskMediaOutput{}).Where("task_id=? AND user_id=? AND state IN ? AND (lease_expires_at IS NULL OR lease_expires_at<=?)", task.ID, task.UserID, []string{model.MediaRepair, model.MediaSupplement}, time.Now()).Updates(map[string]any{"next_attempt_at": time.Now(), "attempts": 0})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrTaskStateConflict
	}
	return nil
}

// 补交锁定同一份已结算账单和原检查点，不更改计量。并发补交遇到版本变化时重新合并。
func (r *Repository) SaveSupplement(task *model.Task, order *model.BillingOrder, encrypted, id, message string) error {
	var locked model.BillingOrder
	if err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=? AND task_id=? AND user_id=? AND team_id=? AND billing_mode=? AND status=?", order.ID, task.ID, order.UserID, order.TeamID, order.BillingMode, model.BillingStatusSettled).Take(&locked).Error; err != nil {
		return err
	}
	if locked.ImageUsage == nil || order.ImageUsage == nil || !slices.Equal(locked.ImageUsage.Outputs, order.ImageUsage.Outputs) {
		return ErrTaskStateConflict
	}
	updated := r.db.Model(&model.Task{}).Where("id=? AND user_id=? AND status=? AND media_stage='partial' AND billing_order_id=? AND media_recovery_json=?", task.ID, task.UserID, model.TaskStatusFailed, order.ID, task.MediaRecoveryJSON).Updates(map[string]any{"media_recovery_json": encrypted, "error": message})
	if updated.Error != nil {
		return updated.Error
	}
	if updated.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	var resource model.Resource
	if err := r.db.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id=? AND user_id=? AND status=?", id, task.UserID, model.ResourceStatusReady).Take(&resource).Error; err != nil {
		return err
	}
	return r.db.Clauses(clause.OnConflict{DoNothing: true}).Create(&model.TaskResourceReference{TaskID: task.ID, ResourceID: id, Role: model.TaskResourceRecovery}).Error
}
