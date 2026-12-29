package app

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

// 补传 worker：把本地兜底的生成作品上传到原定对象存储，成功后切换资源行。
// 资源 ID 和访问链接不变；本地文件在切换后保留一段时间再删，避免打断正在进行的读取。
const (
	resourceOffloadInterval       = 30 * time.Second
	resourceOffloadBatch          = 10
	resourceOffloadLease          = 15 * time.Minute
	resourceOffloadLocalRetention = 15 * time.Minute
)

var resourceOffloadDelays = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, time.Hour}

func resourceOffloadRetryDelay(attempts int) time.Duration {
	if attempts >= 1 && attempts <= len(resourceOffloadDelays) {
		return resourceOffloadDelays[attempts-1]
	}
	if attempts < 1 {
		return resourceOffloadDelays[0]
	}
	return 2 * time.Hour
}

func (s *Service) startResourceOffloadWorker() {
	s.runWorkerLoop(func(ctx context.Context) {
		ticker := time.NewTicker(resourceOffloadInterval)
		defer ticker.Stop()
		for {
			s.drainResourceOffloadJobs(ctx, resourceOffloadBatch)
			s.cleanupOffloadedLocalFiles()
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func (s *Service) drainResourceOffloadJobs(ctx context.Context, limit int) {
	// 同一轮里某个存储位置写入失败后，不再对它发起新的上传，只顺延剩余任务。
	blocked := map[string]bool{}
	for index := 0; index < limit && ctx.Err() == nil; index++ {
		owner := newID()
		job, err := s.repo.ClaimNextResourceOffloadJob(owner, resourceOffloadLease)
		if err != nil {
			slog.Warn("resource offload claim failed", "error", err)
			return
		}
		if job == nil {
			return
		}
		s.processResourceOffloadJob(ctx, job, owner, blocked)
	}
}

func offloadTargetKey(job *model.ResourceOffloadJob) string {
	return storageBreakerKey(&model.Resource{Provider: job.TargetProvider, Endpoint: job.TargetEndpoint, Bucket: job.TargetBucket})
}

func (s *Service) retryResourceOffload(job *model.ResourceOffloadJob, owner, code, message string) {
	if err := s.repo.RetryResourceOffloadJob(job.ID, owner, code, truncateRunes(message, 1000), time.Now().Add(resourceOffloadRetryDelay(job.Attempts))); err != nil {
		slog.Warn("resource offload retry update failed", "jobId", job.ID, "error", err)
	}
}

func (s *Service) processResourceOffloadJob(ctx context.Context, job *model.ResourceOffloadJob, owner string, blocked map[string]bool) {
	resource, err := s.repo.Resource(job.ResourceID)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		s.retryResourceOffload(job, owner, job.LastErrorCode, "读取资源失败："+err.Error())
		return
	}
	if err != nil || resource.UserID != job.UserID || resource.Status != model.ResourceStatusReady || resource.Provider != "local" || resource.ObjectKey != job.LocalObjectKey {
		// 取消任务不具有删除对象的权限，删除由资源清理流程负责。
		if err := s.repo.FinishResourceOffloadJob(job.ID, owner, model.ResourceOffloadStatusCancelled, map[string]any{"last_error": "资源已删除或已变更"}); err != nil {
			slog.Warn("resource offload cancel failed", "jobId", job.ID, "error", err)
		}
		return
	}
	// 转码会把播放副本状态写回资源行，等转码结束再切换，避免远端资源带上本地播放副本。
	if resource.PlaybackStatus == model.PlaybackStatusProcessing {
		s.retryResourceOffload(job, owner, job.LastErrorCode, "等待播放副本转码完成")
		return
	}
	key := offloadTargetKey(job)
	if blocked[key] {
		s.retryResourceOffload(job, owner, job.LastErrorCode, job.LastError)
		return
	}
	file, err := os.Open(filepath.Join(s.dataDir, "resources", filepath.FromSlash(job.LocalObjectKey)))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			// 本地唯一副本丢失，无法自动恢复，保留记录供人工处理。
			slog.Error("resource offload local file missing", "jobId", job.ID, "resourceId", job.ResourceID)
			if finishErr := s.repo.FinishResourceOffloadJob(job.ID, owner, model.ResourceOffloadStatusFailed, map[string]any{"last_error_code": "local_missing", "last_error": "本地兜底文件不存在"}); finishErr != nil {
				slog.Warn("resource offload finish failed", "jobId", job.ID, "error", finishErr)
			}
			return
		}
		s.retryResourceOffload(job, owner, "local_open_failed", err.Error())
		return
	}
	ctx, cancel := withMediaLease(ctx, resourceOffloadLease, func() error {
		return s.repo.RenewResourceOffload(job.ID, owner, job.Attempts, resourceOffloadLease)
	})
	defer cancel()
	digest, err := s.offloadDigestContext(ctx, job)
	if err != nil {
		_ = file.Close()
		s.retryResourceOffload(job, owner, "verify_failed", "本地原件无法核验，未覆盖远端对象")
		return
	}
	target := &model.Resource{ID: resource.ID, UserID: resource.UserID, Kind: resource.Kind, Provider: job.TargetProvider, Endpoint: job.TargetEndpoint, Bucket: job.TargetBucket, StorageSettingID: job.TargetStorageSettingID, ObjectKey: job.TargetObjectKey, MimeType: resource.MimeType, Size: resource.Size}
	setting, err := s.ossSettingForResourceRetry(job.UserID, target)
	if err != nil {
		_ = file.Close()
		s.retryResourceOffload(job, owner, "storage_config", err.Error())
		return
	}
	started := time.Now()
	etag, err := putOSSObjectContext(ctx, s.storageSettingWithRuntimePolicy(setting), job.TargetObjectKey, resource.MimeType, resource.Size, trackMediaRead(ctx, file))
	_ = file.Close()
	if err == nil {
		target.Status = model.ResourceStatusReady
		err = s.verifyArchivedBytesContext(ctx, target, digest)
		if err != nil {
			s.retryResourceOffload(job, owner, "verify_failed", "目标原件回读失败或内容不一致，保留本地文件")
			s.logResourceOffload(job, resource, started, errors.New("对象存储补传校验失败"))
			return
		}
	}
	mediaStorageBreaker.record(key, err)
	if err != nil {
		blocked[key] = true
		failure := classifyStorageError(err)
		s.retryResourceOffload(job, owner, failure.Label(), err.Error())
		s.logResourceOffload(job, resource, started, err)
		return
	}
	if err := s.repo.CompleteVerifiedOffload(job, owner, etag, resource.PlaybackObjectKey, time.Now().Add(resourceOffloadLocalRetention)); err != nil {
		s.retryResourceOffload(job, owner, "switch_failed", "资源位置或领取状态变化，保留副本等待核对")
		return
	}
	if err := s.repo.ExpediteResourceOffloadJobs(job.TargetProvider, job.TargetEndpoint, job.TargetBucket, time.Now()); err != nil {
		slog.Warn("resource offload expedite failed", "error", err)
	}
	s.logResourceOffload(job, resource, started, nil)
}

func (s *Service) removeOffloadFiles(objectKey, playbackKey string) bool {
	if err := s.deleteLocalResourceObject(objectKey); err != nil {
		slog.Warn("resource offload local cleanup failed", "error", err)
		return false
	}
	if err := s.deleteLocalResourceObject(assets.ThumbnailObjectKey(objectKey)); err != nil {
		slog.Warn("resource offload thumbnail cleanup failed", "error", err)
		return false
	}
	if playbackKey != "" {
		if err := os.Remove(filepath.Join(s.dataDir, playbackDirName, filepath.Base(playbackKey))); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Warn("resource offload playback cleanup failed", "error", err)
		}
	}
	return true
}

func (s *Service) cleanupOffloadedLocalFiles() {
	jobs, err := s.repo.DueResourceOffloadCleanups(time.Now(), 50)
	if err != nil {
		slog.Warn("resource offload cleanup query failed", "error", err)
		return
	}
	for _, job := range jobs {
		if err := s.cleanupOffloadCopy(&job); err != nil {
			_, statErr := os.Lstat(s.resourceObjectPath(job.LocalObjectKey))
			missing := errors.Is(statErr, os.ErrNotExist)
			if deferErr := s.repo.DeferOffloadCleanup(&job, missing); deferErr != nil {
				slog.Warn("更新补传副本清理计划失败", "jobId", job.ID, "error", deferErr)
			}
		}
	}
}

func (s *Service) cleanupOffloadCopy(job *model.ResourceOffloadJob) error {
	resource, err := s.repo.ResourceForUser(job.UserID, job.ResourceID)
	if err != nil {
		return err
	}
	if resource.Provider != job.TargetProvider || resource.ObjectKey != job.TargetObjectKey || resource.Endpoint != job.TargetEndpoint || resource.Bucket != job.TargetBucket {
		return errors.New("补传对象已变化")
	}
	digest, err := s.offloadDigest(job)
	if err != nil {
		return err
	}
	if err = s.verifyArchivedBytes(resource, digest); err != nil {
		if job.TaskID == "" {
			// 手工迁移没有生成任务检查点，保留本地副本等待再次核验。
			return err
		}
		return s.restoreOffloadCopy(resource, job, digest)
	}
	return s.repo.CleanupVerifiedCopy(job, func() error {
		if !s.removeOffloadFiles(job.LocalObjectKey, job.LocalPlaybackKey) {
			return errors.New("本地副本清理失败")
		}
		return nil
	})
}

func (s *Service) offloadDigest(job *model.ResourceOffloadJob) (string, error) {
	return s.offloadDigestContext(context.Background(), job)
}

func (s *Service) offloadDigestContext(ctx context.Context, job *model.ResourceOffloadJob) (string, error) {
	path := s.resourceObjectPath(job.LocalObjectKey)
	info, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Size() != job.Size {
		return "", errMediaObjectMissing
	}
	digest, err := mediaFileDigestContext(ctx, path)
	if err != nil || job.TaskID == "" {
		return digest, err
	}
	task, err := s.repo.TaskForUser(job.UserID, job.TaskID)
	if err != nil {
		return "", err
	}
	if task.MediaRecoveryJSON != "" {
		cp, err := s.decodeMediaCheckpoint(task)
		if err != nil {
			return "", err
		}
		for _, item := range cp.Items {
			if item.ResourceID == job.ResourceID && item.SHA256 != "" && item.SHA256 != digest {
				return "", errMediaObjectMissing
			}
		}
	}
	return digest, nil
}

// 只能恢复任务加密记录中与同一输出绑定、摘要一致的原件。
func (s *Service) restoreOffloadCopy(resource *model.Resource, job *model.ResourceOffloadJob, digest string) error {
	task, err := s.repo.TaskForUser(job.UserID, job.TaskID)
	if err != nil {
		return err
	}
	cp, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return err
	}
	for i, item := range cp.Items {
		if item.ResourceID == resource.ID && item.SHA256 != "" && item.SHA256 == digest && resource.UploadKey != nil && *resource.UploadKey == *mediaUploadKey(task.ID, i) {
			return s.repo.RestoreVerifiedLocal(job)
		}
	}
	return errors.New("本地副本与归档记录不一致")
}

func (s *Service) logResourceOffload(job *model.ResourceOffloadJob, resource *model.Resource, started time.Time, err error) {
	entry := model.ApiCallLog{UserID: job.UserID, TaskID: job.TaskID, Source: "backend-task", Capability: resource.Kind, RequestKind: "offload", Method: "INTERNAL", Path: "resource/offload", Status: model.ApiCallStatusSucceeded, DurationMs: time.Since(started).Milliseconds()}
	if err != nil {
		entry.Status, entry.ErrorCode, entry.Error = model.ApiCallStatusFailed, "media_offload_failed", mediaStageLabel("offload")
		if label := classifyStorageError(err).Label(); label != "" {
			entry.Error += "（存储返回 " + label + "）"
		}
	}
	if logErr := s.LogAPICall(entry); logErr != nil {
		slog.Warn("resource offload log failed", "jobId", job.ID, "error", logErr)
	}
}
