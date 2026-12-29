package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"strconv"
	"time"

	"yingce/backend/internal/imagebilling"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func mediaSourceExpiry(raw string) *time.Time {
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil
	}
	q := u.Query()
	if ts, err := strconv.ParseInt(q.Get("Expires"), 10, 64); err == nil && ts > 0 && ts < 253402300800 {
		return ptr(time.Unix(ts, 0).UTC())
	}
	for _, prefix := range []string{"X-Amz-", "X-Oss-", "X-Goog-"} {
		start, err := time.Parse("20060102T150405Z", q.Get(prefix+"Date"))
		seconds, parseErr := strconv.ParseInt(q.Get(prefix+"Expires"), 10, 32)
		if err == nil && parseErr == nil && seconds > 0 {
			return ptr(start.Add(time.Duration(seconds) * time.Second))
		}
	}
	return nil
}

// 保存中的进度仅在任务检查点中维护。逐项记录从原件落库或缺图进入补交时开始。
func mediaOutputRow(task *model.Task, cp *mediaCheckpoint, i int) model.TaskMediaOutput {
	item := cp.Items[i]
	row := model.TaskMediaOutput{TaskID: task.ID, UserID: task.UserID, Kind: cp.Mode, OutputIndex: i, State: model.MediaArchived, SourceExpiresAt: mediaSourceExpiry(item.Reference.URL), ResourceID: item.ResourceID, Digest: item.SHA256, Size: item.Bytes}
	if item.ResourceID == "" {
		row.State, row.Reason = model.MediaSupplement, "source_unavailable"
		if item.InvalidSource {
			row.Digest = ""
			row.Size = 0
		}
		if item.Reference.URL != "" || cp.SourceTaskID != "" || cp.Manifest != nil {
			row.NextAttemptAt = ptr(time.Now())
		}
	}
	return row
}

func (s *Service) processDueMediaOutputs(ctx context.Context, kind string) error {
	for range 8 {
		if s.IsDraining() || ctx.Err() != nil {
			break
		}
		row, err := s.repo.ClaimMediaOutputKind(newID(), time.Now(), kind)
		if err != nil || row == nil {
			return err
		}
		if err := s.runMediaOutput(ctx, row); errors.Is(err, errMediaRecoveryBusy) {
			break
		} else if err != nil {
			slog.Warn("原件恢复未完成", "taskId", row.TaskID, "index", row.OutputIndex, "attempt", row.Attempts, "errorType", fmt.Sprintf("%T", err))
		}
	}
	return nil
}

func (s *Service) runMediaOutput(ctx context.Context, row *model.TaskMediaOutput) error {
	lease := *row
	ctx, cancel := withMediaLease(ctx, repository.MediaOutputLease, func() error {
		return s.repo.RenewMediaOutput(&lease)
	})
	defer cancel()
	err := s.processMediaOutput(ctx, row)
	if errors.Is(err, errMediaRecoveryBusy) {
		if deferErr := s.repo.DeferBusyMediaOutput(row); deferErr != nil {
			return deferErr
		}
		return err
	}
	if err == nil {
		if path := s.mediaTempPath(row.StagedName); path != "" {
			if removeErr := os.Remove(path); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
				slog.Warn("补交暂存文件清理失败", "taskId", row.TaskID)
			}
		}
		return nil
	}
	var next *time.Time
	_, stagedErr := os.Stat(s.mediaTempPath(row.StagedName))
	if row.Attempts < 100 || stagedErr == nil && !errors.Is(err, repository.ErrTaskStateConflict) {
		next = ptr(time.Now().Add(min(time.Minute<<min(row.Attempts-1, 4), 15*time.Minute)))
	}
	reason := "restore_failed"
	if errors.Is(err, errMediaObjectMissing) {
		reason = "digest_mismatch"
	}
	return errors.Join(err, s.repo.FinishMediaOutput(row, reason, next))
}

// 整单失败时只修复已允许交付的原件，不借修复补交缺失项或恢复已退款订单。
func (s *Service) canRepairOriginal(task *model.Task) (bool, error) {
	if task.Status != model.TaskStatusFailed {
		return task.Status == model.TaskStatusSucceeded, nil
	}
	if task.BillingOrderID == "" {
		return true, nil
	}
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		return false, err
	}
	return mediaOrderAllowsOriginal(*task, *order), nil
}

func (s *Service) processMediaOutput(ctx context.Context, row *model.TaskMediaOutput) error {
	task, err := s.repo.TaskForUser(row.UserID, row.TaskID)
	if err != nil {
		return err
	}
	if !isCanvasMediaResult(*task) || task.Type != "canvas_"+row.Kind {
		return repository.ErrTaskStateConflict
	}
	cp, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return err
	}
	index := row.OutputIndex
	if cp.Mode != row.Kind || index < 0 || index >= len(cp.Items) || cp.Items[index].ResourceID != row.ResourceID {
		return repository.ErrTaskStateConflict
	}
	policy, err := s.runtimeConcurrencySetting()
	if err != nil {
		return err
	}
	channelID := ""
	if cp.SourceConfig != nil {
		channelID = firstNonEmpty(cp.SourceConfig.ChannelID, systemChannelIDFromBaseURL(cp.SourceConfig.BaseURL))
	}
	release, err := s.mediaSaves.tryAcquire(cp.Mode, channelID, policy)
	if err != nil {
		return err
	}
	defer release()
	if row.State == model.MediaRepair {
		allowed, err := s.canRepairOriginal(task)
		if err != nil {
			return err
		}
		if !allowed {
			return repository.ErrTaskStateConflict
		}
		if err := s.repairArchivedOutput(ctx, task, cp, row); err != nil {
			return err
		}
		return s.repo.FinishMediaOutput(row, "", nil)
	}
	if row.State != model.MediaSupplement || row.Kind != "image" || row.ResourceID != "" || task.Status != model.TaskStatusFailed || task.MediaStage != "partial" || cp.ImageReceipt == nil {
		return repository.ErrTaskStateConflict
	}
	order, err := s.mediaRecoveryOrder(task)
	if err != nil {
		return err
	}
	if order.Status != model.BillingStatusSettled || order.BillingMode != imagebilling.Mode || order.ImageUsage == nil || len(order.ImageUsage.Outputs) == 0 {
		return repository.ErrTaskStateConflict
	}
	for _, out := range order.ImageUsage.Outputs {
		if out.Index == index || out.Index < 0 || out.Index >= len(cp.Items) || cp.Items[out.Index].ResourceID == "" {
			return repository.ErrTaskStateConflict
		}
	}
	if _, err := s.mediaTaskProject(task); err != nil {
		return err
	}
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, index))
	if err != nil {
		return err
	}
	if resource == nil || resource.Status != model.ResourceStatusReady {
		path, mime, err := s.stageOriginalOutput(ctx, task, cp, row)
		if err != nil {
			return err
		}
		resource, _, err = s.storeTaskMediaFile(task, index, path, mime, "image", resource, taskMediaStorageOptions{ctx: ctx, allowLocalFallback: true})
		if err != nil {
			return err
		}
	}
	if resource.Kind != "image" || resource.Size != row.Size || resource.Status != model.ResourceStatusReady {
		return repository.ErrTaskStateConflict
	}
	item := &cp.Items[index]
	if err := s.verifyArchivedBytesContext(ctx, resource, row.Digest); err != nil {
		item.TempName, item.SHA256 = row.StagedName, row.Digest
		if rescueErr := s.rescueUnreadableUpload(task, cp, index, resource, err); rescueErr != nil {
			return rescueErr
		}
	}
	item.ResourceID, item.Bytes, item.SHA256, item.MIMEType = resource.ID, resource.Size, row.Digest, resource.MimeType
	item.TempName, item.FailureStage, item.InvalidSource = "", "", false
	row.ResourceID = resource.ID
	return s.commitSupplement(task, cp, row, order)
}

func (s *Service) commitSupplement(task *model.Task, cp *mediaCheckpoint, row *model.TaskMediaOutput, order *model.BillingOrder) error {
	raw, err := json.Marshal(cp)
	if err != nil {
		return err
	}
	encrypted, err := s.encryptSettingSecret(string(raw))
	if err != nil {
		return err
	}
	delivered := 0
	for _, item := range cp.Items {
		if item.ResourceID != "" {
			delivered++
		}
	}
	message := fmt.Sprintf("已保存 %d/%d 张图片，找回的原图已免费补交。", delivered, len(cp.Items))
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	return s.repo.Transaction(func(tx *repository.Repository) error {
		if err := tx.SaveSupplement(task, order, encrypted, row.ResourceID, message); err != nil {
			return err
		}
		if err := tx.FinishMediaOutput(row, "", nil); err != nil {
			return err
		}
		writer := Service{repo: tx, dataDir: s.dataDir}
		i := row.OutputIndex
		if delivered < len(cp.Items) {
			return writer.registerMediaItems(*task, "image", cp.Items, i)
		}
		// 复用原任务完成事务登记全部作品和画布写回意图，跳过模型与计费流程。
		outputs := make([]any, len(cp.Items))
		for i, item := range cp.Items {
			resource, err := tx.ResourceForUser(task.UserID, item.ResourceID)
			if err != nil {
				return err
			}
			if resource.Status != model.ResourceStatusReady || resource.UploadKey == nil || *resource.UploadKey != *mediaUploadKey(task.ID, i) {
				return repository.ErrTaskStateConflict
			}
			outputs[i] = taskMediaResourceOutput(task.UserID, resource, item)
		}
		result := map[string]any{"mode": "image", "images": outputs}
		if len(cp.ImageReceipt.Usage) > 0 {
			result["usage"] = cp.ImageReceipt.Usage
		}
		body, err := json.Marshal(result)
		if err != nil {
			return err
		}
		completed := *task
		completed.MediaRecoveryJSON, completed.Error = encrypted, ""
		return writer.saveTaskCompletionWithinStorageQuota(&completed, body, nil, false)
	})
}
