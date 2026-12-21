package app

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
)

func TestAdminChannelModelTestBeforeEnablingChannel(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	service, db := newMediaRecoveryTestService(t)
	var err error
	service.coordinator, err = platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"OK"}}]}`))
	}))
	defer upstream.Close()
	channel := model.ModelChannel{ID: "pending", Scope: model.ChannelScopeSystem, Enabled: false, BaseURL: upstream.URL, APIKey: "fixture", ConcurrencyLimit: 3}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	req := ChannelModelRequest{ModelKey: "demo", Capability: "text", Protocol: "chat-completion"}
	req.CapabilityConfig = DefaultModelCapabilityConfigForModel(req.Protocol, req.ModelKey)
	user := &model.User{ID: "user", Role: model.UserRoleUser}
	if _, err := service.TestAdminChannelModel(t.Context(), user, channel.ID, req); authStatus(err) != http.StatusForbidden {
		t.Fatalf("non-admin test should be forbidden, got %v", err)
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	if _, err := service.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected one upstream test, got %d", calls.Load())
	}
	if release, _, err := service.AcquireChannelSlot(t.Context(), channel.ID, "", time.Minute); err == nil {
		release()
		t.Fatal("normal traffic acquired a disabled channel")
	}
}

func TestAdminChannelImageTestChecksReturnedBytes(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	svc, db := newMediaRecoveryTestService(t)
	var err error
	svc.coordinator, err = platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	png := testPNG(t, 24, 24)
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/images/generations" {
			t.Error("unexpected image request")
		}
		raw := png
		if calls.Add(1) == 1 {
			raw = []byte("upstream error instead of image")
		}
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(raw)}}}); err != nil {
			t.Error(err)
		}
	}))
	defer upstream.Close()
	channel := model.ModelChannel{ID: "image-test", Scope: model.ChannelScopeSystem, Enabled: true, BaseURL: upstream.URL + "/v1", APIKey: "fixture"}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	req := ChannelModelRequest{ModelKey: "gpt-image-2.5", Capability: "image", Protocol: "openai-image"}
	req.CapabilityConfig = DefaultModelCapabilityConfigForModel(req.Protocol, req.ModelKey)
	if result, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); result != nil || authStatus(err) != http.StatusBadGateway {
		t.Errorf("non-image response should fail the admin test: %v", err)
	}
	if _, err := svc.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 2 {
		t.Fatalf("got %d upstream calls, want 2", calls.Load())
	}
}

func TestAdminChannelModelSendsDeclaredVideoDefaults(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	service, db := newMediaRecoveryTestService(t)
	var err error
	service.coordinator, err = platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	var requests []map[string]any
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(request.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		requests = append(requests, body)
		response.Header().Set("Content-Type", "application/json")
		_, _ = response.Write([]byte(`{"status":"succeeded","video_url":"data:video/mp4;base64,dmlkZW8="}`))
	}))
	defer upstream.Close()
	channel := model.ModelChannel{ID: "admin-test", Scope: model.ChannelScopeSystem, Enabled: true, BaseURL: upstream.URL, APIKey: "fixture"}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	req := ChannelModelRequest{ModelKey: "doubao-seedance-2-0-mini-260615", Capability: "video", Protocol: "volcengine-ark-video"}
	if _, err := service.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err == nil {
		t.Fatal("missing video profile accepted")
	}
	req.CapabilityConfig = DefaultModelCapabilityConfigForModel(req.Protocol, req.ModelKey)
	video := req.CapabilityConfig.Video
	video.DefaultRatio, video.DefaultResolution, video.Duration.Default = "9:16", "480p", 8
	if _, err := service.TestAdminChannelModel(t.Context(), admin, channel.ID, req); err != nil {
		t.Fatal(err)
	}
	if len(requests) != 1 || requests[0]["ratio"] != "9:16" || requests[0]["resolution"] != "480p" || requests[0]["duration"] != float64(8) {
		t.Fatalf("upstream requests: %v", requests)
	}
}
