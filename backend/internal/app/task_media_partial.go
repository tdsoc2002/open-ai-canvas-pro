package app

import (
	"context"
	"fmt"

	"yingce/backend/internal/imagebilling"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

// 仅在下载已停止重试后按实际交付张数结算。整单价、退款以及不一致的计量交原核账流程处理。
func (s *Service) deliverPartialImages(task *model.Task, cp *mediaCheckpoint) (bool, error) {
	if !isCanvasMediaResult(*task) || cp.Mode != "image" || cp.ImageReceipt == nil || task.BillingOrderID == "" || len(cp.Items) < 2 || cp.ManualOnly {
		return false, nil
	}
	order, err := s.mediaRecoveryOrder(task)
	if err != nil {
		return false, err
	}
	if order.BillingMode != imagebilling.Mode || (order.Status != model.BillingStatusRunning && order.Status != model.BillingStatusReserved && order.Status != model.BillingStatusUncertain) {
		return false, nil
	}
	items := make([]any, len(cp.Items))
	var delivered []int
	var missing []model.TaskMediaOutput
	for i, item := range cp.Items {
		if item.FailureStage != "" && item.FailureStage != "download" {
			return false, nil
		}
		if item.ResourceID == "" {
			if item.SHA256 != "" && !item.InvalidSource {
				return false, nil
			}
			missing = append(missing, mediaOutputRow(task, cp, i))
			continue
		}
		resource, err := s.repo.ResourceForUser(task.UserID, item.ResourceID)
		if err != nil {
			return false, err
		}
		if resource.Kind != "image" || resource.Status != model.ResourceStatusReady || resource.UploadKey == nil || *resource.UploadKey != *mediaUploadKey(task.ID, i) {
			return false, repository.ErrTaskStateConflict
		}
		if err := s.verifyArchivedBytes(resource, item.SHA256); err != nil {
			return false, err
		}
		items[i] = taskMediaResourceOutput(task.UserID, resource, item)
		delivered = append(delivered, i)
	}
	if len(delivered) == 0 || len(delivered) == len(items) {
		return false, nil
	}
	terminal := *task
	err = s.repo.Transaction(func(tx *repository.Repository) error {
		if err := tx.CheckMediaRegistrationLease(task); err != nil {
			return err
		}
		writer := Service{repo: tx, dataDir: s.dataDir}
		if err := writer.recordArchivedImageUsage(context.Background(), task, cp, items); err != nil {
			return err
		}
		if err := writer.registerMediaItems(*task, "image", cp.Items, delivered...); err != nil {
			return err
		}
		if err := tx.SettleBillingOrder(order.ID, task.ProviderRequestID); err != nil {
			return err
		}
		if err := tx.SaveTaskMediaCheckpoint(&terminal, task.MediaRecoveryJSON, "partial", task.ProviderRequestID); err != nil {
			return err
		}
		if err := tx.SaveMediaOutputs(missing); err != nil {
			return err
		}
		terminal.Status, terminal.Stage = model.TaskStatusFailed, "部分作品已交付"
		terminal.Error = fmt.Sprintf("已保存 %d/%d 张图片，可从任务详情下载。未保存的图片未收取输出费用。", len(delivered), len(items))
		return writer.terminalCoordinator().markTerminalState(&terminal)
	})
	if err != nil {
		return false, err
	}
	*task = terminal
	return true, nil
}
