package platform

import (
	"context"
	"time"

	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

const TaskWorkerConcurrency = defaultWorkerConcurrency

// Host 由组合根注入，避免 platform → app 回环。
type Host interface {
	RequireAdmin(user *model.User) error
	AppendAudit(tx *repository.Repository, actor *model.User, action, targetType, targetID, summary string, metadata any) error
	ApplyAgentSessionLimit(limit int) error
	ChannelConcurrencyLimit(ctx context.Context, channelID string) (int, error)
}

type nopHost struct{}

func (nopHost) RequireAdmin(*model.User) error   { return nil }
func (nopHost) ApplyAgentSessionLimit(int) error { return nil }
func (nopHost) AppendAudit(*repository.Repository, *model.User, string, string, string, string, any) error {
	return nil
}
func (nopHost) ChannelConcurrencyLimit(context.Context, string) (int, error) {
	return 0, nil
}

type Service struct {
	repo               *repository.Repository
	host               Host
	Coordinator        *Coordinator
	concurrencyCache   *BoundedReadCache[string, RuntimeTaskPolicy]
	runtimePolicyCache *BoundedReadCache[string, RuntimePolicySetting]
}

func New(repo *repository.Repository, coordinator *Coordinator, host Host) *Service {
	if host == nil {
		host = nopHost{}
	}
	return &Service{
		repo:               repo,
		host:               host,
		Coordinator:        coordinator,
		concurrencyCache:   NewBoundedReadCache[string, RuntimeTaskPolicy](1, 1024, 1, 2*time.Second),
		runtimePolicyCache: NewBoundedReadCache[string, RuntimePolicySetting](1, 8192, 1, 2*time.Second),
	}
}

func (s *Service) requireAdmin(user *model.User) error {
	if s == nil || s.host == nil {
		return kernel.Unauthorized("请先登录")
	}
	return s.host.RequireAdmin(user)
}

func (s *Service) saveAdminSetting(actor *model.User, setting *model.SystemSetting, action, summary string, before, after any) error {
	return s.repo.Transaction(func(tx *repository.Repository) error {
		if err := tx.SaveSystemSetting(setting); err != nil {
			return err
		}
		return s.host.AppendAudit(tx, actor, action, "system_setting", setting.Key, summary, map[string]any{"before": before, "after": after})
	})
}
