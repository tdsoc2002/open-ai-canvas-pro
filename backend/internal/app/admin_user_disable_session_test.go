package app

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestUpdateUserEmailPatch(t *testing.T) {
	verifiedAt := time.Now()
	actor := &model.User{ID: "admin", Username: "admin", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	for _, tc := range []struct {
		name, payload, wantEmail string
		wantVerified             bool
	}{
		{"omitted", `{"displayName":"New name"}`, "old@example.com", true},
		{"unchanged", `{"email":"OLD@example.com"}`, "old@example.com", true},
		{"changed", `{"email":"New@example.com"}`, "new@example.com", false},
		{"cleared", `{"email":""}`, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := &Service{repo: repository.New(newBulkUserTestDB(t))}
			user := &model.User{ID: "member", Username: "member", Email: "old@example.com", EmailVerifiedAt: &verifiedAt, Role: model.UserRoleUser, Status: model.UserStatusActive}
			if err := svc.repo.Create(user); err != nil {
				t.Fatal(err)
			}
			var req UpdateUserRequest
			if err := json.Unmarshal([]byte(tc.payload), &req); err != nil {
				t.Fatal(err)
			}
			if _, err := svc.UpdateUser(actor, user.ID, req); err != nil {
				t.Fatal(err)
			}
			got, err := svc.repo.User(user.ID)
			if err != nil {
				t.Fatal(err)
			}
			if got.Email != tc.wantEmail || (got.EmailVerifiedAt != nil) != tc.wantVerified {
				t.Errorf("email = %q, verified = %t", got.Email, got.EmailVerifiedAt != nil)
			}
		})
	}
}

func TestAdminUserFailedWritePreservesAccountAndSessions(t *testing.T) {
	db := newBulkUserTestDB(t)
	svc := &Service{repo: repository.New(db)}
	admin := &model.User{ID: "admin", Username: "admin", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "member", Username: "member", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, row := range []any{admin, user, &model.AuthSession{ID: "session", UserID: user.ID}} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, req := range []UpdateUserRequest{{Role: "unknown"}, {Status: "unknown"}} {
		req.DisplayName = "invalid edit"
		if _, err := svc.UpdateUser(admin, user.ID, req); authStatus(err) != 400 {
			t.Errorf("invalid role or status returned %v, want 400", err)
		}
	}
	if saved, err := svc.repo.User(user.ID); err != nil || saved.DisplayName != user.DisplayName {
		t.Fatal("invalid role or status allowed a partial update")
	}
	missingGroup := "missing"
	if _, err := svc.UpdateUser(admin, user.ID, UpdateUserRequest{Status: model.UserStatusDisabled, UserGroup: &missingGroup}); err == nil {
		t.Fatal("invalid group accepted")
	}
	if _, err := svc.repo.AuthSession("session"); err != nil {
		t.Errorf("invalid edit revoked session: %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateAdminUser(admin, CreateAdminUserRequest{Username: "new-member", Password: "test-password", Role: model.UserRoleUser, Status: model.UserStatusActive}); err == nil {
		t.Fatal("creation succeeded without audit")
	}
	if _, err := svc.repo.UserByUsername("new-member"); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Errorf("expected no user after failed creation, got %v", err)
	}
	if _, err := svc.UpdateUser(admin, user.ID, UpdateUserRequest{DisplayName: "Changed"}); err == nil {
		t.Fatal("edit succeeded without audit")
	}
	if err := svc.DeleteUser(admin, user.ID); err == nil {
		t.Fatal("disable succeeded without audit")
	}
	got, err := svc.repo.User(user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != model.UserStatusActive || got.DisplayName != user.DisplayName {
		t.Errorf("failed changes persisted: status = %q, name = %q", got.Status, got.DisplayName)
	}
	if _, err := svc.repo.AuthSession("session"); err != nil {
		t.Errorf("failed disable revoked session: %v", err)
	}
}

func TestUpdateUserDisableRevokesSessions(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.User{}, &model.AuthSession{}, &model.AdminAuditEvent{}); err != nil {
		t.Fatal(err)
	}
	svc := &Service{repo: repository.New(db)}
	actor := &model.User{ID: "admin", Username: "admin", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := model.User{ID: "member", Username: "member", Role: model.UserRoleUser, Status: model.UserStatusActive}
	other := model.User{ID: "other", Username: "other", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, u := range []*model.User{actor, &user, &other} {
		if err := db.Create(u).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, session := range []model.AuthSession{
		{ID: "one", UserID: user.ID, TokenHash: hashToken("token-one"), ExpiresAt: time.Now().Add(time.Hour)},
		{ID: "two", UserID: user.ID, TokenHash: hashToken("token-two"), ExpiresAt: time.Now().Add(time.Hour)},
		{ID: "other", UserID: other.ID, TokenHash: hashToken("token-other"), ExpiresAt: time.Now().Add(time.Hour)},
	} {
		if err := db.Create(&session).Error; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.UpdateUser(actor, user.ID, UpdateUserRequest{DisplayName: "Creator"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CurrentUser("one.token-one"); err != nil {
		t.Fatalf("profile edit revoked session: %v", err)
	}
	if _, err := svc.UpdateUser(actor, user.ID, UpdateUserRequest{Status: model.UserStatusDisabled}); err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&model.AuthSession{}).Where("user_id = ?", user.ID).Count(&count).Error; err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("disabled user session count = %d, want 0", count)
	}
	if _, err := svc.UpdateUser(actor, user.ID, UpdateUserRequest{Status: model.UserStatusActive}); err != nil {
		t.Fatal(err)
	}
	for _, cookie := range []string{"one.token-one", "two.token-two"} {
		if _, err := svc.CurrentUser(cookie); err == nil {
			t.Errorf("old cookie revived after re-enable: %s", cookie)
		}
	}
	if _, err := svc.CurrentUser("other.token-other"); err != nil {
		t.Fatalf("other user's session revoked: %v", err)
	}
}
