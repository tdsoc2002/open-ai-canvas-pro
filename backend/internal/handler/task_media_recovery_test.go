package handler

import (
	"github.com/gin-gonic/gin"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestTaskMediaRecoveryHTTPAuthenticationAndOwnership(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: ":memory:"})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	for _, item := range []any{
		&model.User{ID: "delivery-admin", Username: "delivery-admin", Email: "delivery-admin@example.invalid", Role: model.UserRoleAdmin, Status: model.UserStatusActive},
		&model.AuthSession{ID: "admin-session", UserID: "delivery-admin", TokenHash: auth.HashToken("admin-test-token"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.Task{ID: "delivery-task", UserID: "media-user", ProjectID: "canvas", Type: "canvas_image", Status: model.TaskStatusSucceeded, Prompt: "private-prompt"},
		&model.CanvasTaskDelivery{TaskID: "delivery-task", UserID: "media-user", CanvasID: "canvas", NodeID: "node", State: model.CanvasDeliveryRecoverable, Reason: "binding_changed"},
		&model.User{ID: "media-user", Username: "media-user", Email: "media@example.invalid", Role: model.UserRoleUser, Status: model.UserStatusActive},
		&model.AuthSession{ID: "media-session", UserID: "media-user", TokenHash: auth.HashToken("test-token"), ExpiresAt: time.Now().Add(time.Hour)},
		&model.Task{ID: "legacy-task", UserID: "media-user", Status: model.TaskStatusFailed},
		&model.Task{ID: "foreign-task", UserID: "other-user", Status: model.TaskStatusFailed},
	} {
		if err := db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
	router := gin.New()
	dir := t.TempDir()
	svc := service.New(repository.New(db), dir)
	previous := runtimeService
	ConfigureRuntime(svc)
	t.Cleanup(func() { ConfigureRuntime(previous) })
	RegisterTaskRoutes(router.Group("/api"), svc)
	registerWorkspaceResourceFiles(router.Group("/api"), svc)
	if err := os.MkdirAll(filepath.Join(dir, "resources"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "resources", "test.mp4"), []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Resource{ID: "test-video", Kind: "video", UserID: "media-user", Provider: "local", Status: model.ResourceStatusReady, ObjectKey: "test.mp4", MimeType: "video/mp4", Size: 8}).Error; err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		session string
		status  int
	}{{"", 401}, {"admin-session.admin-test-token", 404}, {"media-session.test-token", 206}} {
		req := httptest.NewRequest("GET", "/api/resources/test-video/file?download=1&fallback=1", nil)
		if tc.session != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: tc.session})
		}
		req.Header.Set("Range", "bytes=1-3")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != tc.status {
			t.Fatalf("fallback status=%d want=%d", rec.Code, tc.status)
		}
		if tc.status == 206 && (rec.Body.String() != "rig" || !strings.Contains(rec.Header().Get("Content-Disposition"), "attachment") || rec.Header().Get("Location") != "" || rec.Header().Get("Cache-Control") != "private, no-store") {
			t.Fatal("invalid original range", rec.Header())
		}
	}
	registerAdminAPILogRoutes(router.Group("/api"), svc)
	for _, tc := range []struct {
		method, session string
		status          int
	}{
		{"GET", "", 401}, {"GET", "media-session.test-token", 403}, {"POST", "media-session.test-token", 403}, {"GET", "admin-session.admin-test-token", 200}, {"POST", "admin-session.admin-test-token", 200}, {"POST", "admin-session.admin-test-token", 400},
	} {
		path := "/api/admin/media-deliveries"
		if tc.method == "POST" {
			path += "/delivery-task/retry"
		}
		req := httptest.NewRequest(tc.method, path, strings.NewReader(`{"phase":"canvas"}`))
		req.Header.Set("Content-Type", "application/json")
		if tc.session != "" {
			req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: tc.session})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != tc.status || strings.Contains(w.Body.String(), "private-prompt") || (tc.method == "GET" && tc.status == 200 && !strings.Contains(w.Body.String(), "delivery-task")) {
			t.Fatalf("monitor %s expected %d got %d %s", tc.method, tc.status, w.Code, w.Body.String())
		}
	}
	for _, tc := range []struct {
		id   string
		auth bool
		want int
	}{
		{"legacy-task", false, http.StatusUnauthorized},
		{"legacy-task", true, http.StatusBadRequest},
		{"foreign-task", true, http.StatusNotFound},
		{"missing-task", true, http.StatusNotFound},
	} {
		r := httptest.NewRequest(http.MethodPost, "/api/tasks/"+tc.id+"/recover-media", nil)
		if tc.auth {
			r.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: "media-session.test-token"})
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Fatalf("%s auth=%v: %d %s", tc.id, tc.auth, w.Code, w.Body.String())
		}
	}
}
