package app

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"yingce/backend/internal/model"
)

func TestDevTDChannelUsesOnlyLocalCredentials(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer fixture-local" {
			t.Error("unexpected catalog request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/catalog/models":
			_, _ = w.Write([]byte(`{"object":"list","data":[]}`))
		case "/v1/tools/models":
			_, _ = w.Write([]byte(`{"success":true,"data":[]}`))
		default:
			t.Error("unexpected endpoint")
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	keyfile := filepath.Join(t.TempDir(), "dev.key")
	if err := os.WriteFile(keyfile, []byte("fixture-local\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CANVAS_DEV_TD_CHANNEL_ID", "td-dev")
	t.Setenv("CANVAS_DEV_TD_BASE_URL", srv.URL)
	t.Setenv("CANVAS_DEV_TD_KEY_FILE", keyfile)
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", srv.Listener.Addr().String())
	svc := &Service{}
	stored := model.ModelChannel{ID: "td-dev", BaseURL: "https://ai.tack2ai.cn/v1", APIFormat: "openai", APIKey: "fixture-original", SecretKey: "secret", ProxyURL: "http://proxy.invalid", HeadersJSON: "[]"}
	channel, err := svc.channelForRequest(&stored, nil)
	if err != nil {
		t.Fatal(err)
	}
	if channel.BaseURL != srv.URL || channel.APIKey != "fixture-local" || channel.SecretKey != "" || channel.HeadersJSON != "" || channel.ProxyURL != "" || stored.APIKey != "fixture-original" || stored.BaseURL != "https://ai.tack2ai.cn/v1" {
		t.Fatal("development and shared credentials must be isolated")
	}
	if _, err := svc.fetchAdminChannelModelCatalog(t.Context(), nil, channel); err != nil {
		t.Fatal(err)
	}
	srv.Close()
	if _, err := svc.fetchAdminChannelModelCatalog(t.Context(), nil, channel); err == nil {
		t.Fatal("a stopped local gateway must fail catalog discovery")
	}
	ctx := withProviderAnalytics(t.Context(), svc, model.Task{InputJSON: `{"config":{"channelId":"td-dev"}}`})
	if meta := ctx.Value(providerAnalyticsKey{}).(providerAnalyticsContext); meta.ChannelID != stored.ID || meta.ProxyURL != "" {
		t.Fatal("generation inherited the original proxy")
	}
	other := model.ModelChannel{ID: "other", BaseURL: stored.BaseURL}
	if got, err := svc.channelForRequest(&other, nil); err != nil || got.BaseURL != stored.BaseURL || got.APIKey != "" {
		t.Fatal("changed an unrelated channel")
	}
	t.Setenv("CANVAS_DEV_TD_KEY_FILE", filepath.Join(t.TempDir(), "missing"))
	if _, err := svc.channelForRequest(&stored, nil); err == nil {
		t.Fatal("used original credentials without development key")
	}
	t.Setenv("CANVAS_DEV_TD_KEY_FILE", keyfile)
	for _, target := range []string{"https://ai.tack2ai.cn", srv.URL + "/v1", "http://127.0.0.1:1", ""} {
		t.Setenv("CANVAS_DEV_TD_BASE_URL", target)
		if _, err := svc.channelForRequest(&stored, nil); err == nil {
			t.Fatal("accepted invalid development endpoint")
		}
	}
}

func TestDevTDRejectsInvalidEndpointAndKey(t *testing.T) {
	channel := model.ModelChannel{BaseURL: "https://ai.tack2ai.cn/v1", APIFormat: "openai"}
	keyFile := filepath.Join(t.TempDir(), "td.key")
	t.Setenv("CANVAS_DEV_TD_KEY_FILE", keyFile)
	if err := os.WriteFile(keyFile, []byte("local-fixture"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"127.0.0.1:0", "127.0.0.1:65536", "192.0.2.1:5174", "[::1]:5174", "127.0.0.1:5174"} {
		t.Setenv("CANVAS_DEV_TD_BASE_URL", "http://"+host)
		t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", host)
		wantValid := host == "[::1]:5174" || host == "127.0.0.1:5174"
		if _, err := devTDConnection(channel); (err == nil) != wantValid {
			t.Errorf("unexpected validation result for %s", host)
		}
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(keyFile, 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := devTDConnection(channel); err == nil {
			t.Error("accepted a publicly readable key file")
		}
		if err := os.Chmod(keyFile, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, raw := range []string{"", "one\ntwo", "bad\x00key"} {
		if err := os.WriteFile(keyFile, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := devTDConnection(channel); err == nil {
			t.Error("accepted an invalid local token")
		}
	}
}

func TestDevTDChannelCatalogAndTaskIsolation(t *testing.T) {
	svc, db := newChannelModelTestService(t)
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	stored := model.ModelChannel{ID: "td", Scope: model.ChannelScopeSystem, Enabled: true,
		BaseURL: "https://ai.tack2ai.cn/v1", APIFormat: "openai", APIKey: "fixture-original",
		ProxyURL: "http://proxy.invalid", HeadersJSON: `[{"name":"X-From-Channel","value":"shared"}]`}
	if err := db.Create(&stored).Error; err != nil {
		t.Fatal(err)
	}
	keyFile := filepath.Join(t.TempDir(), "td.key")
	if err := os.WriteFile(keyFile, []byte("fixture-local"), 0o600); err != nil {
		t.Fatal(err)
	}
	var rotate atomic.Bool
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-local" || r.Header.Get("X-From-Channel") != "" {
			t.Error("unexpected gateway credentials")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/catalog/models":
			if rotate.Load() {
				if err := os.WriteFile(keyFile, []byte("fixture-rotated"), 0o600); err != nil {
					t.Error(err)
				}
			}
			_, _ = w.Write([]byte(tack2aiNewModels))
		case "/v1/tools/models":
			_, _ = w.Write([]byte(`{"success":true,"data":[]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer gateway.Close()
	t.Setenv("CANVAS_DEV_TD_CHANNEL_ID", stored.ID)
	t.Setenv("CANVAS_DEV_TD_BASE_URL", gateway.URL)
	t.Setenv("CANVAS_DEV_TD_KEY_FILE", keyFile)
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", gateway.Listener.Addr().String())
	ch, err := svc.SystemChannel(stored.ID)
	if err != nil || ch.BaseURL != gateway.URL || ch.APIKey != "fixture-local" || ch.ProxyURL != "" {
		t.Fatalf("unexpected runtime connection: %v", err)
	}
	ref, err := svc.protocolConnectionRef(ch)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := svc.FetchAdminChannelModels(t.Context(), admin, stored.ID)
	if err != nil || preview.Added != 0 || len(preview.Catalog) == 0 || !slices.Contains(preview.Models, "future-chat") {
		t.Fatalf("expected catalog preview without unconfirmed imports: %v", err)
	}
	before, err := svc.ReadAdminChannelCatalog(t.Context(), admin, stored.ID)
	if err != nil || !before.FirstRead || !slices.Contains(before.Models, "future-chat") {
		t.Fatalf("initial catalog read: %v", err)
	}
	status, err := svc.AdminChannelCatalogStatus(admin, stored.ID)
	if err != nil || status.Stale {
		t.Fatalf("expected a current snapshot: %v", err)
	}
	rotate.Store(true)
	if _, err := svc.ReadAdminChannelCatalog(t.Context(), admin, stored.ID); err == nil || !strings.Contains(err.Error(), "连接配置已变化") {
		t.Fatalf("accepted a catalog from the previous connection: %v", err)
	}
	status, err = svc.AdminChannelCatalogStatus(admin, stored.ID)
	if err != nil || !status.Stale || status.ReadAt == nil || !status.ReadAt.Equal(before.ReadAt) {
		t.Fatalf("unexpected snapshot after key rotation: %v", err)
	}
	current, err := svc.SystemChannel(stored.ID)
	if err != nil {
		t.Fatal(err)
	}
	binding := taskProtocolBinding{ChannelID: stored.ID, ChannelModelID: "video", ConnectionRef: ref,
		ProviderID: "tack2ai-video", Digest: "release", UpstreamModel: "fixture-video"}
	if _, err := svc.boundChannelModel(binding, current, &model.ChannelModel{ID: binding.ChannelModelID}, &providerConfig{}); err == nil || !strings.Contains(err.Error(), "凭据已更换") {
		t.Fatalf("old task must be rejected after rotation: %v", err)
	}
	newBinding := binding
	newBinding.ConnectionRef, err = svc.protocolConnectionRef(current)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(newBinding)
	if err != nil || requireSameVideoDraftBinding(binding, string(raw)) == nil {
		t.Fatalf("old draft must be rejected after rotation: %v", err)
	}
	original, err := svc.adminSystemChannel(stored.ID)
	if err != nil || original.APIKey != stored.APIKey || original.BaseURL != stored.BaseURL || original.ProxyURL != stored.ProxyURL || original.HeadersJSON != stored.HeadersJSON {
		t.Fatalf("changed stored channel: %v", err)
	}
}
