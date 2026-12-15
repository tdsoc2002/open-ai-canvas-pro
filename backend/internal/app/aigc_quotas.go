package app

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
	tcerr "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/errors"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/profile"
	vod "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/vod/v20180717"
	"yingce/backend/internal/model"
)

const aigcQuotaRefreshInterval = 5 * time.Minute

type AigcQuota struct {
	QuotaType    string `json:"quotaType"`
	QuotaLimit   int64  `json:"quotaLimit"`
	Usage        int64  `json:"usage"`
	Remaining    int64  `json:"remaining"`
	Unit         string `json:"unit"`
	QuotaPeriod  string `json:"quotaPeriod"`
	Status       string `json:"status"`
	ErrorCode    string `json:"errorCode,omitempty"`
	ErrorMessage string `json:"errorMessage,omitempty"`
	UpdatedAt    string `json:"updatedAt,omitempty"`
}

type AdminChannelAigcQuota struct {
	ChannelID    string      `json:"channelId"`
	ChannelName  string      `json:"channelName"`
	AppID        int64       `json:"appId"`
	Status       string      `json:"status"`
	Quotas       []AigcQuota `json:"quotas"`
	UpdatedAt    string      `json:"updatedAt,omitempty"`
	ErrorCode    string      `json:"errorCode,omitempty"`
	ErrorMessage string      `json:"errorMessage,omitempty"`
}

func (s *Service) AdminAigcQuotas(actor *model.User) ([]AdminChannelAigcQuota, error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	channels, err := s.repo.SystemChannels(true)
	if err != nil {
		return nil, err
	}
	snapshots, err := s.repo.AigcQuotaSnapshots()
	if err != nil {
		return nil, err
	}
	byChannel := make(map[string][]model.AigcQuotaSnapshot)
	for _, row := range snapshots {
		byChannel[row.ChannelID] = append(byChannel[row.ChannelID], row)
	}
	result := make([]AdminChannelAigcQuota, 0)
	for _, channel := range channels {
		appID := channelTencentVODAppID(channel)
		if appID == 0 {
			continue
		}
		item := AdminChannelAigcQuota{ChannelID: channel.ID, ChannelName: channel.Name, AppID: appID, Status: "not_configured", Quotas: make([]AigcQuota, 0)}
		var lastSuccess time.Time
		for _, row := range byChannel[channel.ID] {
			if row.Status == "error" {
				item.Status, item.ErrorCode, item.ErrorMessage = "error", row.ErrorCode, row.ErrorMessage
				continue
			}
			item.Quotas = append(item.Quotas, quotaFromSnapshot(row))
			if row.UpdatedAt.After(lastSuccess) {
				lastSuccess = row.UpdatedAt
			}
		}
		if !lastSuccess.IsZero() {
			item.UpdatedAt = lastSuccess.Format(time.RFC3339)
			if item.Status != "error" {
				item.Status = "ok"
				if time.Since(lastSuccess) > 24*time.Hour {
					item.Status = "stale"
				}
			}
		}
		result = append(result, item)
	}
	return result, nil
}

func (s *Service) RefreshAdminAigcQuotas(ctx context.Context, actor *model.User) error {
	if err := s.RequireAdmin(actor); err != nil {
		return err
	}
	return s.refreshAigcQuotas(ctx)
}

func (s *Service) refreshAigcQuotas(ctx context.Context) error {
	channels, err := s.repo.WithContext(ctx).SystemChannels(true)
	if err != nil {
		return err
	}
	var failures []error
	for _, channel := range channels {
		if err := ctx.Err(); err != nil {
			return err
		}
		appID := channelTencentVODAppID(channel)
		if appID == 0 {
			continue
		}
		if err := s.refreshChannelAigcQuota(ctx, channel, appID); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

func (s *Service) refreshChannelAigcQuota(ctx context.Context, channel model.ModelChannel, appID int64) error {
	fail := func(status int, code, message string, cause error) error {
		// 管理员离开总览会取消在途查询，不应把渠道标记为同步失败。
		if errors.Is(ctx.Err(), context.Canceled) {
			return ctx.Err()
		}
		var sdkErr *tcerr.TencentCloudSDKError
		if errors.As(cause, &sdkErr) {
			slog.Warn("Tencent VOD quota query failed", "channel_id", channel.ID, "code", sdkErr.Code, "request_id", sdkErr.RequestId)
		} else {
			slog.Warn("AIGC quota refresh failed", "channel_id", channel.ID, "code", code)
		}
		if err := s.repo.RecordAigcQuotaFailure(channel.ID, code, message); err != nil {
			return WrapAppError(http.StatusInternalServerError, "VOD 额度刷新失败，无法保存失败状态", err)
		}
		return WrapAppError(status, message, cause)
	}
	if err := s.decryptSystemChannelSecrets(&channel); err != nil {
		return fail(http.StatusInternalServerError, "credentials", "VOD 渠道凭据读取失败", err)
	}
	rows, err := queryTencentVODQuotas(ctx, channel, appID)
	if err != nil {
		return fail(http.StatusBadGateway, "query", "腾讯云 VOD 额度查询失败", err)
	}
	if len(rows) == 0 {
		return fail(http.StatusBadGateway, "empty", "腾讯云未返回额度，请检查点播应用的配额配置", nil)
	}
	if err := s.repo.WithContext(ctx).ReplaceAigcQuotaSnapshots(channel.ID, rows); err != nil {
		return fail(http.StatusInternalServerError, "save", "VOD 额度保存失败", err)
	}
	return nil
}

func (s *Service) startAigcQuotaWorker() {
	s.runWorkerLoop(func(ctx context.Context) {
		ticker := time.NewTicker(aigcQuotaRefreshInterval)
		defer ticker.Stop()
		for {
			s.runScheduledAigcQuotaRefresh(ctx)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
}

func (s *Service) runScheduledAigcQuotaRefresh(ctx context.Context) {
	lease, acquired, err := s.coordinator.AcquireLease(ctx, "aigc-quota-refresh", 1, aigcQuotaRefreshInterval)
	if err != nil {
		slog.Warn("AIGC quota refresh lease failed", "error", err)
		return
	}
	if !acquired {
		return
	}
	defer lease.Release()
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	if err := s.refreshAigcQuotas(ctx); err != nil {
		slog.Warn("AIGC quota scheduled refresh failed", "error", err)
		return
	}
	slog.Info("AIGC quota scheduled refresh completed")
}

func channelTencentVODAppID(channel model.ModelChannel) int64 {
	if !isTencentVODBaseURL(channel.BaseURL) {
		return 0
	}
	headers, err := ParseOutboundHeadersJSON(channel.HeadersJSON)
	if err != nil {
		return 0
	}
	_, appID, err := splitTencentVODChannelHeaders(headers)
	if err != nil {
		return 0
	}
	return appID
}

func queryTencentVODQuotas(ctx context.Context, channel model.ModelChannel, appID int64) ([]model.AigcQuotaSnapshot, error) {
	cred := common.NewCredential(channel.APIKey, channel.SecretKey)
	profile := profile.NewClientProfile()
	profile.HttpProfile.Endpoint = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(channel.BaseURL), "https://"), "/")
	client, err := vod.NewClient(cred, "ap-guangzhou", profile)
	if err != nil {
		return nil, err
	}
	rows := make([]model.AigcQuotaSnapshot, 0, 3)
	for _, quotaType := range []string{"Image", "Video", "Text"} {
		req := vod.NewDescribeAigcQuotasRequest()
		req.SubAppId = common.Uint64Ptr(uint64(appID))
		req.QuotaType = common.StringPtr(quotaType)
		resp, err := client.DescribeAigcQuotasWithContext(ctx, req)
		if err != nil {
			return nil, err
		}
		if resp.Response == nil {
			return nil, errors.New("腾讯云未返回配额响应")
		}
		for _, item := range resp.Response.QuotaSet {
			if item == nil || item.QuotaLimit == nil || item.Usage == nil {
				return nil, errors.New("腾讯云返回的配额信息不完整")
			}
			limit, usage := int64(*item.QuotaLimit), int64(*item.Usage)
			unit := "token"
			if quotaType == "Image" {
				unit = "张"
			} else if quotaType == "Video" {
				unit = "秒"
			}
			rows = append(rows, model.AigcQuotaSnapshot{QuotaType: quotaType, QuotaLimit: limit, Usage: usage, Remaining: maxInt64(limit-usage, 0), Unit: unit, QuotaPeriod: valueOrEmpty(item.QuotaPeriod), Status: "ok", UpdatedAt: time.Now()})
		}
	}
	return rows, nil
}

func quotaFromSnapshot(row model.AigcQuotaSnapshot) AigcQuota {
	return AigcQuota{QuotaType: row.QuotaType, QuotaLimit: row.QuotaLimit, Usage: row.Usage, Remaining: row.Remaining, Unit: row.Unit, QuotaPeriod: row.QuotaPeriod, Status: row.Status, ErrorCode: row.ErrorCode, ErrorMessage: row.ErrorMessage, UpdatedAt: row.UpdatedAt.Format(time.RFC3339)}
}
func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
func valueOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
