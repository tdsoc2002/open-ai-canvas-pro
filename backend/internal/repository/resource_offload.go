package repository

import (
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// UpsertResourceOffloadJob 为同一资源只保留一条补传记录。资源重试保存时可能再次
// 进入本地兜底，这时用新的本地文件和目标位置覆盖旧记录并重新排队。
func (r *Repository) UpsertResourceOffloadJob(job *model.ResourceOffloadJob) error {
	return r.db.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "resource_id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"user_id", "task_id", "size", "local_object_key", "target_provider", "target_endpoint", "target_bucket",
			"target_storage_setting_id", "target_object_key", "status", "attempts", "last_error_code", "last_error",
			"next_attempt_at", "lease_owner", "lease_expires_at", "local_playback_key", "local_delete_after", "local_deleted_at", "updated_at",
		}),
	}).Create(job).Error
}

// 手工迁移不得覆盖已有补传的租约、任务检查点或待清理的原件记录。
func (r *Repository) QueueResourceOffloads(jobs []model.ResourceOffloadJob) (int64, error) {
	result := r.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "resource_id"}},
		DoNothing: true,
	}).Create(&jobs)
	return result.RowsAffected, result.Error
}

func (r *Repository) ClaimNextResourceOffloadJob(owner string, leaseDuration time.Duration) (*model.ResourceOffloadJob, error) {
	var job model.ResourceOffloadJob
	now := time.Now()
	err := r.db.Transaction(func(tx *gorm.DB) error {
		available := "(status = ? OR (status = ? AND (lease_expires_at IS NULL OR lease_expires_at <= ?))) AND next_attempt_at <= ?"
		query := tx.Where(available, model.ResourceOffloadStatusPending, model.ResourceOffloadStatusProcessing, now, now).
			Order("next_attempt_at asc, created_at asc").Limit(1)
		if r.Dialect() == "postgres" {
			query = query.Clauses(clause.Locking{Strength: "UPDATE", Options: "SKIP LOCKED"})
		}
		result := query.Find(&job)
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		claim := tx.Model(&model.ResourceOffloadJob{}).Where("id = ?", job.ID)
		if r.Dialect() != "postgres" {
			claim = claim.Where(available, model.ResourceOffloadStatusPending, model.ResourceOffloadStatusProcessing, now, now)
		}
		updated := claim.Updates(map[string]any{
			"status":           model.ResourceOffloadStatusProcessing,
			"attempts":         gorm.Expr("attempts + ?", 1),
			"lease_owner":      owner,
			"lease_expires_at": now.Add(leaseDuration),
			"updated_at":       now,
		})
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected == 0 {
			job = model.ResourceOffloadJob{}
			return nil
		}
		return tx.First(&job, "id = ?", job.ID).Error
	})
	if err != nil || job.ID == "" {
		return nil, err
	}
	return &job, nil
}

func (r *Repository) RenewResourceOffload(id, owner string, attempts int, ttl time.Duration) error {
	now := time.Now()
	result := r.db.Model(&model.ResourceOffloadJob{}).
		Where("id=? AND status=? AND lease_owner=? AND attempts=? AND lease_expires_at>?", id, model.ResourceOffloadStatusProcessing, owner, attempts, now).
		UpdateColumn("lease_expires_at", now.Add(ttl))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}

func (r *Repository) RetryResourceOffloadJob(id, owner, code, message string, nextAttemptAt time.Time) error {
	return r.db.Model(&model.ResourceOffloadJob{}).
		Where("id = ? AND status = ? AND lease_owner = ? AND lease_expires_at > ?", id, model.ResourceOffloadStatusProcessing, owner, time.Now()).
		Updates(map[string]any{
			"status": model.ResourceOffloadStatusPending, "last_error_code": code, "last_error": message,
			"next_attempt_at": nextAttemptAt, "lease_owner": "", "lease_expires_at": nil, "updated_at": time.Now(),
		}).Error
}

// FinishResourceOffloadJob 把领取中的任务置为终态（done / cancelled / failed）。
func (r *Repository) FinishResourceOffloadJob(id, owner string, status model.ResourceOffloadStatus, updates map[string]any) error {
	values := map[string]any{"status": status, "lease_owner": "", "lease_expires_at": nil, "updated_at": time.Now()}
	for key, value := range updates {
		values[key] = value
	}
	return r.db.Model(&model.ResourceOffloadJob{}).Where("id = ? AND status = ? AND lease_owner = ? AND lease_expires_at > ?", id, model.ResourceOffloadStatusProcessing, owner, time.Now()).Updates(values).Error
}

// CompleteVerifiedOffload 在同一事务内验证领取轮次、切换资源和安排副本清理。
func (r *Repository) CompleteVerifiedOffload(job *model.ResourceOffloadJob, owner, etag, playback string, deleteAfter time.Time) error {
	return r.Transaction(func(tx *Repository) error {
		now := time.Now()
		claim := tx.db.Model(&model.ResourceOffloadJob{}).
			Where("id=? AND resource_id=? AND local_object_key=? AND status=? AND lease_owner=? AND attempts=? AND lease_expires_at>?", job.ID, job.ResourceID, job.LocalObjectKey, model.ResourceOffloadStatusProcessing, owner, job.Attempts, now).
			Updates(map[string]any{"status": model.ResourceOffloadStatusDone, "local_playback_key": playback, "local_delete_after": deleteAfter, "last_error": "", "last_error_code": "", "lease_owner": "", "lease_expires_at": nil, "updated_at": now})
		if claim.Error != nil {
			return claim.Error
		}
		if claim.RowsAffected != 1 {
			return ErrTaskStateConflict
		}
		ok, err := tx.SwitchResourceToObjectStorage(job, etag)
		if err != nil {
			return err
		}
		if !ok {
			return ErrTaskStateConflict
		}
		return nil
	})
}

// 只有与当前远端资源匹配且仍保留原件的补传任务可用于回切。
func (r *Repository) RetainedOffload(resource *model.Resource) (*model.ResourceOffloadJob, error) {
	var job model.ResourceOffloadJob
	err := r.db.Where("resource_id=? AND user_id=? AND status=? AND local_deleted_at IS NULL AND target_provider=? AND target_bucket=? AND target_endpoint=? AND target_object_key=?", resource.ID, resource.UserID, model.ResourceOffloadStatusDone, resource.Provider, resource.Bucket, resource.Endpoint, resource.ObjectKey).First(&job).Error
	return &job, err
}

// 回切和清理竞争同一份副本，均先锁定相同的补传记录。
func (r *Repository) RestoreVerifiedLocal(job *model.ResourceOffloadJob) error {
	return r.Transaction(func(tx *Repository) error {
		now := time.Now()
		current := tx.retainedCopy(job).Updates(map[string]any{"status": model.ResourceOffloadStatusPending, "next_attempt_at": now.Add(time.Minute), "last_error_code": "origin_unreadable", "last_error": "远端校验失败，已切回本地原件", "local_delete_after": nil})
		if current.Error != nil {
			return current.Error
		}
		if current.RowsAffected != 1 {
			return ErrTaskStateConflict
		}
		updated := tx.db.Model(&model.Resource{}).Where("id=? AND user_id=? AND status=? AND provider=? AND endpoint=? AND bucket=? AND object_key=? AND storage_setting_id=? AND size=?", job.ResourceID, job.UserID, model.ResourceStatusReady, job.TargetProvider, job.TargetEndpoint, job.TargetBucket, job.TargetObjectKey, job.TargetStorageSettingID, job.Size).
			Updates(map[string]any{"provider": "local", "object_key": job.LocalObjectKey, "bucket": "", "endpoint": "", "storage_setting_id": "", "e_tag": "", "thumbnail_status": "", "updated_at": now})
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected != 1 {
			return ErrTaskStateConflict
		}
		return nil
	})
}

func (r *Repository) retainedCopy(job *model.ResourceOffloadJob) *gorm.DB {
	return r.db.Model(&model.ResourceOffloadJob{}).Where("id=? AND status=? AND local_deleted_at IS NULL AND local_object_key=? AND local_delete_after=? AND attempts=?", job.ID, model.ResourceOffloadStatusDone, job.LocalObjectKey, job.LocalDeleteAfter, job.Attempts)
}

// SwitchResourceToObjectStorage 只在资源仍是该任务写入的那份本地文件时切换存储位置。
// 资源已删除、已被替换或已切换时返回 false，禁止据此删除对象。
func (r *Repository) SwitchResourceToObjectStorage(job *model.ResourceOffloadJob, etag string) (bool, error) {
	result := r.db.Model(&model.Resource{}).
		Where("id = ? AND user_id = ? AND provider = ? AND object_key = ? AND status = ?", job.ResourceID, job.UserID, "local", job.LocalObjectKey, model.ResourceStatusReady).
		Updates(map[string]any{
			"provider": job.TargetProvider, "endpoint": job.TargetEndpoint, "bucket": job.TargetBucket,
			"storage_setting_id": job.TargetStorageSettingID, "object_key": job.TargetObjectKey, "e_tag": etag,
			// 播放副本只服务本地资源；切到对象存储后与其他远端视频一致，按原片播放。
			"playback_status": model.PlaybackStatusNone, "playback_object_key": "", "playback_error": "",
			"thumbnail_status": "", "thumbnail_mime_type": "", "thumbnail_size": 0, "thumbnail_width": 0, "thumbnail_height": 0,
			"updated_at": time.Now(),
		})
	return result.RowsAffected == 1, result.Error
}

// LocalFallbackBytes 统计仍占用本地磁盘的兜底文件，用于限制兜底总量。
func (r *Repository) LocalFallbackBytes() (int64, error) {
	var total int64
	err := r.db.Model(&model.ResourceOffloadJob{}).
		Select("COALESCE(SUM(size), 0)").
		Where("status IN ? OR (status = ? AND local_deleted_at IS NULL)",
			[]model.ResourceOffloadStatus{model.ResourceOffloadStatusPending, model.ResourceOffloadStatusProcessing, model.ResourceOffloadStatusFailed},
			model.ResourceOffloadStatusDone).
		Scan(&total).Error
	return total, err
}

func (r *Repository) DeferOffloadCleanup(job *model.ResourceOffloadJob, missing bool) error {
	updates := map[string]any{"local_delete_after": time.Now().Add(time.Hour), "last_error_code": "cleanup_deferred", "last_error": "本地副本或远端原件尚未核实"}
	if missing {
		updates = map[string]any{"local_deleted_at": time.Now(), "last_error_code": "copy_missing", "last_error": "本地副本已不存在"}
	}
	return r.retainedCopy(job).Updates(updates).Error
}

func (r *Repository) DueResourceOffloadCleanups(now time.Time, limit int) ([]model.ResourceOffloadJob, error) {
	var jobs []model.ResourceOffloadJob
	err := r.db.Where("status = ? AND local_deleted_at IS NULL AND local_delete_after <= ?", model.ResourceOffloadStatusDone, now).
		Order("local_delete_after asc").Limit(limit).Find(&jobs).Error
	return jobs, err
}

func (r *Repository) CleanupVerifiedCopy(job *model.ResourceOffloadJob, remove func() error) error {
	return r.Transaction(func(tx *Repository) error {
		now := time.Now()
		locked := tx.retainedCopy(job).Where("local_delete_after<=?", now).Updates(map[string]any{"local_deleted_at": now, "updated_at": now})
		if locked.Error != nil {
			return locked.Error
		}
		if locked.RowsAffected != 1 {
			return ErrTaskStateConflict
		}
		var count int64
		if err := tx.db.Model(&model.Resource{}).Where("id=? AND user_id=? AND status=? AND provider=? AND endpoint=? AND bucket=? AND object_key=? AND storage_setting_id=? AND size=?", job.ResourceID, job.UserID, model.ResourceStatusReady, job.TargetProvider, job.TargetEndpoint, job.TargetBucket, job.TargetObjectKey, job.TargetStorageSettingID, job.Size).Count(&count).Error; err != nil {
			return err
		}
		if count != 1 {
			return ErrTaskStateConflict
		}
		referenced, err := tx.LocalObjectReferenced(job.LocalObjectKey)
		if err != nil {
			return err
		}
		if referenced {
			return ErrTaskStateConflict
		}
		return remove()
	})
}

// ResourceOffloadSummary 是管理后台“待同步到对象存储”的概况。
type ResourceOffloadSummary struct {
	Pending       int64      `json:"pending"`
	PendingBytes  int64      `json:"pendingBytes"`
	Failed        int64      `json:"failed"`
	OldestPending *time.Time `json:"oldestPending,omitempty"`
	LastErrorCode string     `json:"lastErrorCode,omitempty"`
}

func (r *Repository) ResourceOffloadSummary() (ResourceOffloadSummary, error) {
	var summary ResourceOffloadSummary
	active := []model.ResourceOffloadStatus{model.ResourceOffloadStatusPending, model.ResourceOffloadStatusProcessing}
	var row struct {
		Count int64
		Bytes int64
	}
	if err := r.db.Model(&model.ResourceOffloadJob{}).Select("COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes").Where("status IN ?", active).Scan(&row).Error; err != nil {
		return summary, err
	}
	summary.Pending, summary.PendingBytes = row.Count, row.Bytes
	if err := r.db.Model(&model.ResourceOffloadJob{}).Where("status = ?", model.ResourceOffloadStatusFailed).Count(&summary.Failed).Error; err != nil {
		return summary, err
	}
	var oldest model.ResourceOffloadJob
	result := r.db.Where("status IN ?", active).Order("created_at asc").Limit(1).Find(&oldest)
	if result.Error != nil {
		return summary, result.Error
	}
	if result.RowsAffected == 1 {
		summary.OldestPending = &oldest.CreatedAt
		var latest model.ResourceOffloadJob
		if err := r.db.Where("status IN ? AND last_error_code <> ''", active).Order("updated_at desc").Limit(1).Find(&latest).Error; err != nil {
			return summary, err
		}
		summary.LastErrorCode = latest.LastErrorCode
	}
	return summary, nil
}

// ExpediteResourceOffloadJobs 在某个存储位置恢复写入后，把同一位置等待退避的补传提前。
func (r *Repository) ExpediteResourceOffloadJobs(provider, endpoint, bucket string, now time.Time) error {
	return r.db.Model(&model.ResourceOffloadJob{}).
		Where("status = ? AND target_provider = ? AND target_endpoint = ? AND target_bucket = ? AND next_attempt_at > ?", model.ResourceOffloadStatusPending, provider, endpoint, bucket, now).
		Updates(map[string]any{"next_attempt_at": now, "updated_at": now}).Error
}

// LocalObjectReferenced 判断是否还有资源行使用这份本地文件，删除本地文件前必须为 false。
func (r *Repository) LocalObjectReferenced(objectKey string) (bool, error) {
	var count int64
	err := r.db.Model(&model.Resource{}).Where("COALESCE(provider, '') IN ? AND object_key = ?", []string{"", "local"}, objectKey).Count(&count).Error
	return count > 0, err
}

func (r *Repository) MoveUnreadableToLocal(original *model.Resource, key string) error {
	result := r.db.Model(&model.Resource{}).Where("id=? AND user_id=? AND upload_key=? AND status=? AND provider=? AND storage_setting_id=? AND endpoint=? AND bucket=? AND object_key=? AND size=?", original.ID, original.UserID, original.UploadKey, model.ResourceStatusReady, original.Provider, original.StorageSettingID, original.Endpoint, original.Bucket, original.ObjectKey, original.Size).
		Updates(map[string]any{"provider": "local", "endpoint": "", "bucket": "", "storage_setting_id": "", "object_key": key, "e_tag": "", "playback_status": "", "playback_object_key": "", "updated_at": time.Now()})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrTaskStateConflict
	}
	return nil
}
