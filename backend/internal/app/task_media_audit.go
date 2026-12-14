package app

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"yingce/backend/internal/model"
)

func (s *Service) auditOriginals(ctx context.Context, tasks []model.Task, deep bool) error {
	repo := s.repo.WithContext(ctx)
	for _, task := range tasks {
		if err := ctx.Err(); err != nil {
			return err
		}
		outputs, count := archivedTaskOutputsWithCount(task)
		failed := task.Status == model.TaskStatusFailed
		if failed {
			allowed, err := s.canRepairOriginal(&task)
			if err != nil {
				slog.Warn("无法核验已交付原件订单", "taskId", task.ID)
				continue
			}
			if !allowed {
				continue
			}
			outputs, _, err = s.partialMediaOutputs(task)
			if err != nil {
				slog.Warn("无法读取部分交付记录", "taskId", task.ID)
				continue
			}
			count = len(outputs)
		}
		ids := make([]string, 0, len(outputs))
		seen := make(map[string]bool, len(outputs))
		for _, item := range outputs {
			if !seen[item.ResourceID] {
				ids = append(ids, item.ResourceID)
				seen[item.ResourceID] = true
			}
		}
		resources, err := repo.ResourcesForUserIDs(task.UserID, ids)
		if err != nil {
			return err
		}
		stage := "completed"
		if count == 0 || len(outputs) != count || len(resources) != len(ids) {
			stage = "original_unreadable"
		}
		// 浅检通过不能清除深检发现的同长度损坏。
		if !deep && task.MediaStage == "original_unreadable" {
			continue
		}
		digests := map[string]string{}
		if deep && task.MediaRecoveryJSON != "" {
			cp, err := s.decodeMediaCheckpoint(&task)
			if err != nil {
				stage = "original_unreadable"
			} else {
				var rows []model.TaskMediaOutput
				for i, item := range cp.Items {
					if item.ResourceID != "" || task.MediaStage == "partial" {
						rows = append(rows, mediaOutputRow(&task, cp, i))
					}
					digests[item.ResourceID] = item.SHA256
				}
				if err := repo.IndexMediaOutputs(rows); err != nil {
					return err
				}
			}
		}
		for i := range resources {
			if err := ctx.Err(); err != nil {
				return err
			}
			resource := &resources[i]
			if "canvas_"+resource.Kind != task.Type {
				stage = "original_unreadable"
				continue
			}
			var checkErr error
			digest := digests[resource.ID]
			// 深检完整回读远程对象时不再额外请求首字节。本地仍须确认普通文件及长度。
			if digest == "" || resource.Provider == "local" {
				checkErr = s.verifyTaskMediaResource(task.UserID, resource)
			}
			if checkErr == nil && digest != "" {
				checkErr = s.checkArchivedDigest(resource, digest)
			}
			if checkErr != nil && !s.tryRestoreOriginal(resource) {
				if err := repo.RequestOriginalRepair(task.UserID, resource.ID); err != nil {
					return err
				}
				stage = "original_unreadable"
			} else if deep && digests[resource.ID] != "" {
				if err := repo.ConfirmOriginalReadable(task.ID, resource.ID, digests[resource.ID]); err != nil {
					return err
				}
			}
		}
		if !failed && task.MediaStage != stage {
			if err := repo.SetMediaAvailability(task, stage); err != nil {
				return err
			}
			if stage != "completed" {
				slog.Warn("已归档作品无法读取", "taskId", task.ID)
			}
		}
	}
	return nil
}

func (s *Service) tryRestoreOriginal(resource *model.Resource) bool {
	if resource.Provider == "local" {
		return false
	}
	job, err := s.repo.RetainedOffload(resource)
	if err != nil {
		return false
	}
	digest, err := s.offloadDigest(job)
	return err == nil && s.restoreOffloadCopy(resource, job, digest) == nil
}

type mediaAuditCursor struct {
	Fast     string
	NextFast time.Time
	Recheck  string
	Deep     string
	NextDeep time.Time
}

func (s *Service) readMediaAuditCursor() mediaAuditCursor {
	var c mediaAuditCursor
	raw, err := os.ReadFile(filepath.Join(s.dataDir, "media-audit.json"))
	if errors.Is(err, os.ErrNotExist) {
		return c
	}
	if err != nil || json.Unmarshal(raw, &c) != nil {
		slog.Warn("原件巡检进度不可用，重新扫描")
		return mediaAuditCursor{}
	}
	return c
}

func (s *Service) saveMediaAuditCursor(c mediaAuditCursor) error {
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(s.dataDir, ".media-audit-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(raw); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), filepath.Join(s.dataDir, "media-audit.json")); err != nil {
		return err
	}
	return syncProtocolVideoDirectory(s.dataDir)
}

func (s *Service) advanceMediaAudit(ctx context.Context, c *mediaAuditCursor) error {
	repo := s.repo.WithContext(ctx)
	now, next := time.Now(), *c
	shallow, err := repo.RecentMediaForAudit(now.Add(-2*time.Minute), 16)
	if err != nil {
		return err
	}
	deep, err := repo.UnavailableMediaForAudit(next.Recheck, 4)
	if err != nil {
		return err
	}
	next.Recheck = ""
	if len(deep) == 4 {
		next.Recheck = deep[len(deep)-1].ID
	}
	for _, scan := range []struct {
		after    *string
		due      *time.Time
		limit    int
		interval time.Duration
		tasks    *[]model.Task
	}{
		{&next.Fast, &next.NextFast, 64, time.Hour, &shallow},
		{&next.Deep, &next.NextDeep, 16, 24 * time.Hour, &deep},
	} {
		if now.Before(*scan.due) {
			continue
		}
		rows, err := repo.MediaAuditBatch(*scan.after, scan.limit)
		if err != nil {
			return err
		}
		*scan.tasks = append(*scan.tasks, rows...)
		if len(rows) == scan.limit {
			*scan.after = rows[len(rows)-1].ID
		} else {
			*scan.after = ""
			*scan.due = now.Add(scan.interval)
		}
	}
	// 同轮交叉命中的任务仅查一次，深检优先，近期任务无需等待慢速回读。
	seen := map[string]bool{}
	duplicate := func(task model.Task) bool {
		if seen[task.ID] {
			return true
		}
		seen[task.ID] = true
		return false
	}
	deep = slices.DeleteFunc(deep, duplicate)
	shallow = slices.DeleteFunc(shallow, duplicate)
	if err := s.auditOriginals(ctx, shallow, false); err != nil {
		return err
	}
	if err := s.auditOriginals(ctx, deep, true); err != nil {
		return err
	}
	if err := s.saveMediaAuditCursor(next); err != nil {
		return err
	}
	*c = next
	return nil
}
