package app

import (
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestAdminChannelModelReportsMissingReleaseAndRejectsEnable(t *testing.T) {
	svc, db, admin := seedBatchUpdates(t)
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", "a").Updates(map[string]any{"enabled": false, "protocol": "missing-provider", "protocol_release": strings.Repeat("1", 64)}).Error; err != nil {
		t.Fatal(err)
	}
	items, err := svc.AdminChannelModels(admin, "channel")
	if err != nil {
		t.Fatal(err)
	}
	var issue string
	for _, item := range items {
		if item.ID == "a" {
			issue = item.ConfigurationIssue
		} else if item.ID == "b" && item.ConfigurationIssue != "" {
			t.Fatal("healthy model marked unavailable", item.ConfigurationIssue)
		}
	}
	if !strings.Contains(issue, "missing-provider") || !strings.Contains(issue, "安装") {
		t.Fatalf("missing repair instructions: %q", issue)
	}
	if _, err := svc.SetAdminChannelModelEnabled(admin, "channel", "a", true); err == nil || err.Error() != issue {
		t.Fatalf("enable with missing release: %v", err)
	}
	item, err := svc.repo.ChannelModelByID("channel", "a")
	if err != nil || item.Enabled {
		t.Fatal("unavailable model enabled", err)
	}
}

func TestAdminModelEnableValidatesProtocolForUnpinnedAndAudioModels(t *testing.T) {
	for _, tc := range []struct {
		name, capability, protocol, digest string
	}{
		{"uninstalled without a digest", "text", "missing-provider", ""},
		{"audio without a capability form", "audio", "missing-audio", strings.Repeat("2", 64)},
		{"protocol belongs to a different capability", "text", "openai-image", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, db, admin := seedBatchUpdates(t)
			if err := db.Model(&model.ChannelModel{}).Where("id = ?", "a").Updates(map[string]any{
				"enabled": true, "capability": tc.capability, "protocol": tc.protocol, "protocol_release": tc.digest,
			}).Error; err != nil {
				t.Fatal(err)
			}
			if _, err := svc.SetAdminChannelModelEnabled(admin, "channel", "a", false); err != nil {
				t.Fatal("must still allow disabling an unavailable model:", err)
			}
			items, err := svc.AdminChannelModels(admin, "channel")
			if err != nil {
				t.Fatal(err)
			}
			var issue string
			for _, item := range items {
				if item.ID == "a" {
					issue = item.ConfigurationIssue
				}
			}
			if issue == "" {
				t.Error("unusable protocol was not reported in the model list")
			}
			if _, err := svc.SetAdminChannelModelEnabled(admin, "channel", "a", true); err == nil || err.Error() != issue {
				t.Errorf("enable error %v differs from model issue %q", err, issue)
			}
			if saved, err := svc.repo.ChannelModelByID("channel", "a"); err != nil || saved.Enabled {
				t.Fatal("model should stay disabled", err)
			}
		})
	}
}

func TestBuildAdminChannelModelHealthCountsWindowsAndRecentResults(t *testing.T) {
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	// 按时间倒序：最新在前。
	logs := []model.ApiCallLog{
		{ChannelID: "c1", Model: "m1", Status: model.ApiCallStatusFailed, StatusCode: 502, DurationMs: 900, CreatedAt: now.Add(-time.Minute)},
		{ChannelID: "c1", Model: "m1", Status: model.ApiCallStatusSucceeded, DurationMs: 100, CreatedAt: now.Add(-time.Hour)},
		{ChannelID: "c1", Model: "m1", Status: model.ApiCallStatusSucceeded, DurationMs: 200, CreatedAt: now.Add(-48 * time.Hour)},
		{ChannelID: "c2", Model: "m1", Status: model.ApiCallStatusSucceeded, DurationMs: 300, CreatedAt: now.Add(-72 * time.Hour)},
	}
	report := buildAdminChannelModelHealth(logs, now)
	if len(report.Items) != 2 {
		t.Fatalf("items = %d, want 2", len(report.Items))
	}
	first := report.Items[0]
	if first.ChannelID != "c1" || first.Requests24h != 2 || first.Succeeded24h != 1 || first.Failed24h != 1 || first.Requests7d != 3 {
		t.Fatalf("c1 counts = %+v", first)
	}
	if first.SuccessRate24h == nil || *first.SuccessRate24h != 0.5 {
		t.Fatalf("c1 24h rate = %v", first.SuccessRate24h)
	}
	if len(first.RecentResults) != 3 || !first.RecentResults[0] || first.RecentResults[2] {
		t.Fatalf("recent results must be oldest-first with the failure last: %v", first.RecentResults)
	}
	if first.LastErrorCode != "HTTP 502" || first.LastFailedAt == nil {
		t.Fatalf("last failure = %q %v", first.LastErrorCode, first.LastFailedAt)
	}
	second := report.Items[1]
	if second.Requests24h != 0 || second.SuccessRate24h != nil || second.Requests7d != 1 {
		t.Fatalf("c2 without 24h samples must report a nil rate: %+v", second)
	}
}
