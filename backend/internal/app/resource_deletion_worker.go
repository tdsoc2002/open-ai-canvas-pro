package app

import (
	"context"
	"errors"
	"log"
	"log/slog"
	"math"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const resourceDeletionLease = 2 * time.Minute
const incompleteResourceRetention = time.Hour
const detachedReadyResourceRetention = 24 * time.Hour

type resourceCleanupCursor struct {
	archived *model.Asset
	detached *model.Resource
}

func (s *Service) startResourceDeletionWorker(ctx context.Context) {
	s.runWorkerLoop(func(ctx context.Context) {
		s.backfillTaskResourceReferences(ctx)
		s.drainResourceDeletionJobs(32)
		s.cleanupExpiredTeamAssetPublications()
		after := s.runPeriodicResourceCleanup(resourceCleanupCursor{})
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		lastPeriodicCleanup := time.Now()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.backfillTaskResourceReferences(ctx)
				s.drainResourceDeletionJobs(32)
				s.cleanupExpiredTeamAssetPublications()
				if time.Since(lastPeriodicCleanup) >= time.Hour {
					after = s.runPeriodicResourceCleanup(after)
					lastPeriodicCleanup = time.Now()
				}
			}
		}
	})
}

func (s *Service) runPeriodicResourceCleanup(after resourceCleanupCursor) resourceCleanupCursor {
	s.cleanupStaleAnnouncementImageDrafts()
	after.archived = s.cleanupExpiredArchivedAssets(after.archived)
	after.detached = s.cleanupDetachedResources(after.detached)
	if err := s.cleanupMediaStaging(); err != nil {
		slog.Warn("media staging cleanup failed", "error", err)
	}
	return after
}

func (s *Service) backfillTaskResourceReferences(ctx context.Context) {
	if err := s.repo.WithContext(ctx).BackfillTaskResourceReferences(50); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "task resource reference backfill failed", "error", err)
	}
}

func (s *Service) cleanupDetachedResources(after *model.Resource) *model.Resource {
	const batchSize = 500
	now := time.Now()
	candidates, err := s.repo.ResourceCleanupCandidates(
		now.Add(-incompleteResourceRetention),
		now.Add(-detachedReadyResourceRetention),
		after, batchSize,
	)
	if err != nil {
		log.Printf("detached resource cleanup query failed: %v", err)
		return after
	}
	byUser := map[string][]model.Resource{}
	for _, resource := range candidates {
		byUser[resource.UserID] = append(byUser[resource.UserID], resource)
	}
	for userID, resources := range byUser {
		if err := s.cleanupDetachedUserResources(userID, resources); err != nil {
			log.Printf("detached resource cleanup failed for user %s: %v", userID, err)
		}
	}
	// 已引用的原件仍会留在候选集，按扫描位置推进，不能只依赖删除腾出下一批。
	if len(candidates) == batchSize {
		last := candidates[batchSize-1]
		return &model.Resource{ID: last.ID, CreatedAt: last.CreatedAt}
	}
	return nil
}

func (s *Service) cleanupDetachedUserResources(userID string, candidates []model.Resource) error {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	resourceIDs := make([]string, 0, len(candidates))
	candidateSet := make(map[string]struct{}, len(candidates))
	for _, resource := range candidates {
		resourceIDs = append(resourceIDs, resource.ID)
		candidateSet[resource.ID] = struct{}{}
	}
	snapshot, err := s.repo.ResourceReferenceSnapshot(userID, "", resourceIDs)
	if err != nil {
		return err
	}
	referenced := map[string]struct{}{}
	retained, err := s.repo.OfficialRecommendationResourceIDs()
	if err != nil {
		return err
	}
	for resourceID := range retained {
		referenced[resourceID] = struct{}{}
	}
	// Site assets are global references and are not part of a user's canvas snapshot.
	for resourceID := range s.appearanceResourceReferences(resourceIDs) {
		referenced[resourceID] = struct{}{}
	}
	// 在活动配置之后读取保留记录：重置事务提交前后至少有一处引用。
	keys := make([]string, 0, len(resourceIDs))
	for _, resourceID := range resourceIDs {
		keys = append(keys, retainedAppearanceResourcePrefix+resourceID)
	}
	kept, err := s.repo.SystemSettingKeys(keys)
	if err != nil {
		return err
	}
	for _, key := range kept {
		referenced[strings.TrimPrefix(key, retainedAppearanceResourcePrefix)] = struct{}{}
	}
	for _, reference := range snapshot.Direct {
		if _, exists := candidateSet[reference.ResourceID]; exists {
			referenced[reference.ResourceID] = struct{}{}
		}
	}
	for _, document := range snapshot.Documents {
		for resourceID := range documentReferencedResourceIDs(document.PrimaryJSON, candidateSet) {
			referenced[resourceID] = struct{}{}
		}
		for resourceID := range documentReferencedResourceIDs(document.SecondaryJSON, candidateSet) {
			referenced[resourceID] = struct{}{}
		}
	}
	// 旧检查点没有 recovery 索引；新任务也可能刚写完对象就中断，来不及登记资源 ID。
	// 只有正常引用都未命中的上传记录才需要解密该账号的待归档检查点。
	unindexed := make(map[string]string)
	for _, resource := range candidates {
		if _, found := referenced[resource.ID]; !found && resource.UploadKey != nil {
			unindexed[*resource.UploadKey] = resource.ID
		}
	}
	if len(unindexed) > 0 {
		err := s.visitPendingMediaCheckpoints(userID, func(taskID string, checkpoint *mediaCheckpoint) {
			for index, item := range checkpoint.Items {
				if id := unindexed[*mediaUploadKey(taskID, index)]; id != "" {
					referenced[id] = struct{}{}
				}
				if item.ResourceID != "" {
					referenced[item.ResourceID] = struct{}{}
				}
			}
		})
		if err != nil {
			return err
		}
	}
	detached := make([]model.Resource, 0, len(candidates))
	for _, resource := range candidates {
		if _, exists := referenced[resource.ID]; !exists {
			detached = append(detached, resource)
		}
	}
	if len(detached) == 0 {
		return nil
	}
	detachedIDs := make([]string, 0, len(detached))
	for _, resource := range detached {
		detachedIDs = append(detachedIDs, resource.ID)
	}
	physicalObjects := map[string]*model.Resource{}
	for index := range detached {
		resource := &detached[index]
		if strings.TrimSpace(resource.ObjectKey) == "" {
			continue
		}
		sharedCount, countErr := s.repo.ResourceStorageReferenceCount(resource, detachedIDs)
		if countErr != nil {
			return countErr
		}
		if sharedCount == 0 {
			physicalObjects[resourceStorageIdentity(resource)] = resource
		}
	}
	deletionJobs := resourceDeletionJobs(userID, physicalObjects)
	if err := s.repo.DeleteDetachedResources(detached, deletionJobs); err != nil {
		return err
	}
	slog.Info("detached resource cleanup", "removed", len(detached), "user", userID)
	if len(deletionJobs) > 0 {
		s.runWorkerTask(func() { s.drainResourceDeletionJobs(len(deletionJobs)) })
	}
	return nil
}

func (s *Service) cleanupExpiredArchivedAssets(after *model.Asset) *model.Asset {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return after
	}
	retentionDays := policy.Resource.RecycleBinRetentionDays
	if retentionDays <= 0 {
		return nil
	}
	cutoff := time.Now().Add(-time.Duration(retentionDays) * 24 * time.Hour)
	const batchSize = 100
	expired, err := s.repo.FindExpiredArchivedAssets(cutoff, after, batchSize)
	if err != nil {
		log.Printf("expired archived assets query failed: %v", err)
		return after
	}
	deleted := 0
	for _, asset := range expired {
		err := (canvasHost{svc: s}).WithStorageLock(func() error {
			return s.deleteAssetsWithResources(asset.UserID, []string{asset.ID}, false, &cutoff)
		})
		if errors.Is(err, gorm.ErrRecordNotFound) || errors.Is(err, repository.ErrResourceCleanupStillReferenced) {
			continue
		}
		if err != nil {
			log.Printf("expired archived asset delete failed for %s: %v", asset.ID, err)
			continue
		}
		deleted++
	}
	if deleted > 0 {
		slog.Info("recycle bin cleanup", "deleted", deleted, "retention_days", retentionDays)
	}
	// 仍被引用的素材会长期留在回收站，下一轮继续向后扫描，扫完再从头复查。
	if len(expired) == batchSize {
		return &expired[batchSize-1]
	}
	return nil
}

func (s *Service) drainResourceDeletionJobs(limit int) {
	owner := s.workerID
	if owner == "" {
		owner = newID()
	}
	for index := 0; index < limit; index++ {
		job, err := s.repo.ClaimNextResourceDeletionJob(owner, resourceDeletionLease)
		if err != nil {
			log.Printf("resource deletion worker claim failed: %v", err)
			return
		}
		if job == nil {
			return
		}
		resource := &model.Resource{
			ID: job.ResourceID, UserID: job.UserID, Provider: job.Provider,
			Endpoint: job.Endpoint, Bucket: job.Bucket, StorageSettingID: job.StorageSettingID,
			ObjectKey: job.ObjectKey,
		}
		if err := s.deleteStoredResourceObject(job.UserID, resource); err != nil {
			delay := resourceDeletionRetryDelay(job.Attempts)
			if retryErr := s.repo.RetryResourceDeletionJob(job.ID, owner, err.Error(), time.Now().Add(delay)); retryErr != nil {
				log.Printf("resource deletion worker retry update failed for %s: %v", job.ID, retryErr)
			}
			continue
		}
		if err := s.repo.CompleteResourceDeletionJob(job.ID, owner); err != nil {
			log.Printf("resource deletion worker completion failed for %s: %v", job.ID, err)
		}
	}
}

func resourceDeletionRetryDelay(attempts int) time.Duration {
	exponent := math.Min(float64(max(attempts-1, 0)), 8)
	return time.Duration(math.Pow(2, exponent)) * 15 * time.Second
}
