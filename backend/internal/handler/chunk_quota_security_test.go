package handler

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestChunkAdmissionReservesBeforeBody(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.User{}, &model.AuthSession{}, &model.SystemSetting{}, &model.Resource{}, &model.UploadReservation{}, &model.UserDailyUploadUsage{}, &model.UserStorageGrant{}, &model.UserStorageState{}, &model.StorageLocation{}, &model.UserOSSSetting{}, &model.UserDailyActivity{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.User{ID: "chunk-user", Username: "chunk-user", Status: model.UserStatusActive}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.AuthSession{ID: "chunk-session", UserID: "chunk-user", TokenHash: auth.HashToken("test-token"), ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
		t.Fatal(err)
	}
	policy := platform.DefaultRuntimePolicy()
	policy.Resource.ResourceUploadMB = 1
	data, _ := json.Marshal(policy)
	if err := db.Create(&model.SystemSetting{Key: "runtime_policy", ValueJSON: string(data)}).Error; err != nil {
		t.Fatal(err)
	}
	repo := repository.New(db)
	svc := service.New(repo, t.TempDir())
	previous := runtimeService
	ConfigureRuntime(svc)
	t.Cleanup(func() { runtimeService = previous })
	gin.SetMode(gin.TestMode)
	router := gin.New()
	RegisterChunkedUploadRoutes(router.Group("/api"), svc)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Idempotency-Key", "test-logical-upload")
		req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: "chunk-session.test-token"})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	w := call("POST", "/api/resources/uploads", `{"fileName":"large.txt","size":1048576}`)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("large-file admission status=%d body=%s", w.Code, w.Body.String())
	}
	const request = `{"fileName":"test.txt","size":7,"idempotencyKey":"test-logical-upload"}`
	const attempts = 8
	replies := make(chan *httptest.ResponseRecorder, attempts)
	for range attempts {
		go func() { replies <- call("POST", "/api/resources/uploads", request) }()
	}
	w = <-replies
	if w.Code != 200 {
		t.Fatalf("admission status=%d body=%s", w.Code, w.Body.String())
	}
	var response struct {
		Data struct {
			UploadID string `json:"uploadId"`
		} `json:"data"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	id := response.Data.UploadID
	for range attempts - 1 {
		other := <-replies
		if err := json.Unmarshal(other.Body.Bytes(), &response); err != nil || other.Code != http.StatusOK || response.Data.UploadID != id {
			t.Fatalf("concurrent chunk admission diverged: %d %s", other.Code, other.Body.String())
		}
	}
	w = call("POST", "/api/resources/uploads", request)
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || response.Data.UploadID != id || w.Code != http.StatusOK {
		t.Fatalf("lost admission response created a second session: %d %s", w.Code, w.Body.String())
	}
	w = call("POST", "/api/resources/uploads", `{"fileName":"different.txt","size":8,"idempotencyKey":"test-logical-upload"}`)
	if w.Code != http.StatusConflict {
		t.Fatalf("conflicting size status=%d", w.Code)
	}
	t.Cleanup(func() {
		if sess := takeChunkSession(id); sess != nil {
			sess.mu.Lock()
			if err := dropChunkSession(id); err != nil {
				t.Error(err)
			}
			sess.mu.Unlock()
		}
	})
	if used, _ := repo.DailyUploadBytes("chunk-user", time.Now().UTC().Format("2006-01-02")); used != 7 {
		t.Fatalf("before first chunk daily bytes=%d want 7", used)
	}
	var count int64
	if err := db.Model(&model.UploadReservation{}).Where("id = ?", id).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("admission reservation count=%d err=%v", count, err)
	}
	chunkPath := fmt.Sprintf("/api/resources/uploads/%s/chunks/0", id)
	for _, bad := range []string{"short", "too-long"} {
		if got := call("PUT", chunkPath, bad); got.Code != http.StatusBadRequest {
			t.Fatalf("invalid length accepted: %s", got.Body)
		}
	}
	if err := db.Model(&model.UploadReservation{}).Where("id = ?", id).UpdateColumn("expires_at", time.Now().Add(time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	w = call("PUT", chunkPath, "payload")
	if w.Code != 200 {
		t.Fatalf("chunk status=%d body=%s", w.Code, w.Body.String())
	}
	var renewed model.UploadReservation
	if err := db.First(&renewed, "id = ?", id).Error; err != nil || time.Until(renewed.ExpiresAt) < 89*time.Minute {
		t.Fatalf("reservation was not extended: %v", err)
	}
	if replay := call("PUT", chunkPath, "payload"); replay.Code != http.StatusOK {
		t.Fatal(replay.Body.String())
	}
	if mismatch := call("PUT", chunkPath, "changed"); mismatch.Code != http.StatusConflict {
		t.Fatal("conflicting replay accepted")
	}
	var after model.UploadReservation
	if err := db.First(&after, "id = ?", id).Error; err != nil || !after.ExpiresAt.Equal(renewed.ExpiresAt) {
		t.Fatal("replay changed reservation expiry", err)
	}
	if state := call("POST", "/api/resources/uploads", request); !strings.Contains(state.Body.String(), `"received":{"0":`) {
		t.Fatal("missing resume digest", state.Body.String())
	}
	w = call("POST", fmt.Sprintf("/api/resources/uploads/%s/complete", id), "")
	if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"resource"`)) {
		t.Fatalf("complete status=%d body=%s", w.Code, w.Body.String())
	}
	if err := db.Model(&model.UploadReservation{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("remaining reservations=%d err=%v", count, err)
	}
	w = call("POST", fmt.Sprintf("/api/resources/uploads/%s/complete", id), "")
	if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"resource"`)) {
		t.Fatalf("duplicate completion status=%d", w.Code)
	}
	w = call("POST", "/api/resources/uploads", request)
	if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"resource"`)) {
		t.Fatalf("duplicate admission did not reuse result: %s", w.Body.String())
	}
	w = call("POST", "/api/resources/uploads", `{"fileName":"abandon.txt","size":10}`)
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || response.Data.UploadID == id {
		t.Fatalf("new upload failed: %s", w.Body.String())
	}
	w = call("DELETE", "/api/resources/uploads/"+response.Data.UploadID, "")
	if w.Code != 200 || takeChunkSession(response.Data.UploadID) != nil {
		t.Fatalf("cancel status=%d body=%s", w.Code, w.Body.String())
	}
	if used, _ := repo.DailyUploadBytes("chunk-user", time.Now().UTC().Format("2006-01-02")); used != 7 {
		t.Fatalf("replay and cancellation left daily usage %d want 7", used)
	}
	if err := db.Model(&model.UploadReservation{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("cancel left %d reservations, err=%v", count, err)
	}
	t.Run("name limit counts Unicode characters", func(t *testing.T) {
		for _, length := range []int{255, 256} {
			body := fmt.Sprintf(`{"fileName":"%s.txt","size":7}`, strings.Repeat("影", length-4))
			reply := call("POST", "/api/resources/uploads", body)
			if length > 255 {
				if reply.Code != http.StatusBadRequest {
					t.Fatalf("oversized filename status=%d", reply.Code)
				}
				continue
			}
			if reply.Code != http.StatusOK || json.Unmarshal(reply.Body.Bytes(), &response) != nil {
				t.Fatalf("valid filename rejected: %s", reply.Body.String())
			}
			if cancel := call("DELETE", "/api/resources/uploads/"+response.Data.UploadID, ""); cancel.Code != http.StatusOK {
				t.Fatalf("cancel status=%d", cancel.Code)
			}
		}
	})
	t.Run("renewed sessions can be cancelled after the original deadline", func(t *testing.T) {
		sess := &chunkedUploadSession{ID: newUploadSessionID(), UserID: "chunk-user", CreatedAt: time.Now().Add(-chunkUploadTTL), Dir: t.TempDir()}
		registerChunkSession(sess, time.Hour)
		if reply := call("DELETE", "/api/resources/uploads/"+sess.ID, ""); reply.Code != http.StatusOK || takeChunkSession(sess.ID) != nil {
			t.Fatalf("renewed session cancel status=%d", reply.Code)
		}
	})
	t.Run("expired sessions cannot be cancelled", func(t *testing.T) {
		sess := &chunkedUploadSession{ID: newUploadSessionID(), UserID: "chunk-user", CreatedAt: time.Now(), Dir: t.TempDir()}
		registerChunkSession(sess, time.Hour)
		sess.mu.Lock()
		sess.expiresAt = time.Now().Add(-time.Second)
		sess.mu.Unlock()
		if reply := call("DELETE", "/api/resources/uploads/"+sess.ID, ""); reply.Code != http.StatusNotFound || takeChunkSession(sess.ID) != nil {
			t.Fatalf("expired session cancel status=%d", reply.Code)
		}
	})
	t.Run("retry cancellation after release fails", func(t *testing.T) {
		sess := &chunkedUploadSession{ID: newUploadSessionID(), UserID: "chunk-user", CreatedAt: time.Now(), Dir: t.TempDir()}
		releases := 0
		sess.release = func() error {
			releases++
			if releases == 1 {
				return fmt.Errorf("release failed")
			}
			return nil
		}
		registerChunkSession(sess, time.Hour)
		if reply := call("DELETE", "/api/resources/uploads/"+sess.ID, ""); reply.Code != http.StatusInternalServerError {
			t.Fatalf("release failure status=%d", reply.Code)
		}
		if reply := call("DELETE", "/api/resources/uploads/"+sess.ID, ""); reply.Code != http.StatusOK || releases != 2 || takeChunkSession(sess.ID) != nil {
			t.Fatalf("retry status=%d releases=%d", reply.Code, releases)
		}
	})
}
