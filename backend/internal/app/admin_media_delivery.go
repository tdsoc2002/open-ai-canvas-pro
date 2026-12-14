package app

import (
	"errors"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func (s *Service) AdminMediaDeliveries(actor *model.User, page, limit int) (*repository.MediaDeliveryMonitor, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	page, limit = normalizeAdminPage(page, limit)
	return s.repo.MediaDeliveryMonitor(time.Now(), limit, (page-1)*limit)
}

// 重新投递只唤醒现有流程，照常校验归属、节点和版本，不绕过退款订单处理。
func (s *Service) AdminRetryMediaDelivery(actor *model.User, id, phase string) error {
	if err := s.RequireAdmin(actor); err != nil {
		return err
	}
	if s.IsDraining() {
		return BadAuthRequest("服务正在维护，请稍后重试")
	}
	task, err := s.repo.Task(id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return NotFound("任务不存在")
	}
	if err != nil {
		return err
	}
	if !isCanvasMediaResult(*task) {
		return BadAuthRequest("仅支持画布图片和视频任务")
	}
	event, err := newAdminAuditEvent(actor, "media_delivery.retry", "task", id, "重新处理作品交付", map[string]string{"phase": phase})
	if err != nil {
		return err
	}
	switch phase {
	case "original":
		err = s.repo.Transaction(func(tx *repository.Repository) error {
			if err := tx.WakeMediaOutputs(task); err != nil {
				return err
			}
			return tx.AppendAdminAudit(event)
		})
	case "archive":
		if task.Status != model.TaskStatusFailed || task.MediaRecoveryJSON == "" {
			return BadAuthRequest("仅保存失败的作品可以重新归档")
		}
		if task.BillingOrderID != "" {
			order, err := s.mediaRecoveryOrder(task)
			if err != nil {
				return err
			}
			if order.Status == model.BillingStatusRefunded {
				return BadAuthRequest("原订单已退款，请到请求详情选择计费处理方式")
			}
		}
		cp, err := s.decodeMediaCheckpoint(task)
		if err != nil {
			return err
		}
		encrypted, err := s.prepareAdminMediaRecovery(cp, "", "")
		if err != nil {
			return err
		}
		err = s.repo.Transaction(func(tx *repository.Repository) error {
			if err := tx.RequeueTaskMediaRecovery(task, encrypted); err != nil {
				return err
			}
			return tx.AppendAdminAudit(event)
		})
		if err == nil {
			s.wakeTaskDispatcher()
		}
	case "canvas":
		if task.Status != model.TaskStatusSucceeded {
			return BadAuthRequest("作品尚未归档")
		}
		err = s.repo.Transaction(func(tx *repository.Repository) error {
			if err := tx.RetryCanvasDelivery(task.ID, task.UserID); err != nil {
				return err
			}
			return tx.AppendAdminAudit(event)
		})
		if err == nil {
			select {
			case s.canvasDeliveryWake <- struct{}{}:
			default:
			}
		}
	default:
		return BadAuthRequest("交付阶段无效")
	}
	if errors.Is(err, repository.ErrTaskStateConflict) {
		return BadAuthRequest("任务状态已变化，请刷新")
	}
	return err
}
