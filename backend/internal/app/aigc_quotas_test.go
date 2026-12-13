package app

import (
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestAdminAigcQuotaRefreshPreservesLastSuccess(t *testing.T) {
	db := newSQLiteTestDB(t)
	if err := db.AutoMigrate(&model.ModelChannel{}, &model.AigcQuotaSnapshot{}); err != nil {
		t.Fatal(err)
	}
	s := &Service{repo: repository.New(db)}
	admin := &model.User{Role: model.UserRoleAdmin}
	headers, err := EncodeOutboundHeadersJSON([]OutboundHeader{{Name: tencentVODAppIDHeader, Value: "123"}})
	if err != nil {
		t.Fatal(err)
	}
	channel := model.ModelChannel{
		ID: "vod", Scope: model.ChannelScopeSystem, Enabled: true, BaseURL: tencentVODBaseURL,
		HeadersJSON: headers, APIKey: encryptedSettingPrefix + "!",
	}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	read := func(status string) AdminChannelAigcQuota {
		t.Helper()
		items, err := s.AdminAigcQuotas(admin)
		if err != nil || len(items) != 1 || items[0].Status != status {
			t.Fatalf("want status %s, got %+v, err=%v", status, items, err)
		}
		return items[0]
	}
	// 密文格式错误，刷新必须在请求上游之前失败。
	if err := s.RefreshAdminAigcQuotas(t.Context(), admin); err == nil {
		t.Fatal("first refresh reported success")
	}
	if item := read("error"); item.UpdatedAt != "" || len(item.Quotas) != 0 || item.ErrorCode != "credentials" {
		t.Fatalf("unexpected initial failure: %+v", item)
	}

	old := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
	row := model.AigcQuotaSnapshot{ID: "original", QuotaType: "Image", QuotaLimit: 10, Usage: 7, Remaining: 3, Status: "ok", UpdatedAt: old}
	if err := s.repo.ReplaceAigcQuotaSnapshots(channel.ID, []model.AigcQuotaSnapshot{row}); err != nil {
		t.Fatal(err)
	}
	read("stale")
	if err := s.RefreshAdminAigcQuotas(t.Context(), admin); err == nil {
		t.Fatal("refresh reported success after credential failure")
	}
	if item := read("error"); item.UpdatedAt != old.Format(time.RFC3339) || len(item.Quotas) != 1 || item.Quotas[0].Usage != 7 {
		t.Fatalf("lost last successful quota: %+v", item)
	}

	next := model.AigcQuotaSnapshot{QuotaType: "Image", QuotaLimit: 10, Remaining: 10, Status: "ok"}
	if err := s.repo.ReplaceAigcQuotaSnapshots(channel.ID, []model.AigcQuotaSnapshot{next}); err != nil {
		t.Fatal(err)
	}
	if item := read("ok"); item.ErrorMessage != "" || len(item.Quotas) != 1 || item.Quotas[0].Usage != 0 || item.Quotas[0].Remaining != 10 {
		t.Fatalf("unexpected quota after recovery: %+v", item)
	}
	rows, err := s.repo.AigcQuotaSnapshots()
	if err != nil || len(rows) != 1 || rows[0].ID != row.ID {
		t.Fatalf("expected one updated snapshot with original ID, got %+v, err=%v", rows, err)
	}
}
