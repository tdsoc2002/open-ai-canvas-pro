package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

func TestLoginLogMasksAttemptedContacts(t *testing.T) {
	for _, account := range []string{"unknown@example.com", "+8613812345678", "1234567", "\n1234567\t"} {
		masked := MaskLoginAccount(account)
		if !strings.Contains(masked, "*") || strings.Contains(masked, "unknown") || strings.Contains(masked, "1234567") || strings.ContainsAny(masked, "\n\t") {
			t.Fatalf("contact not masked: %q", masked)
		}
	}
}

func TestLoginLogsExcludeIncompleteProfileReauthentication(t *testing.T) {
	s, db, user, cookie := newProfileTestService(t)
	state := model.OAuthState{ID: "reauth-state", Provider: "linuxdo", StateHash: HashToken("profile-reauth-state"), ReauthUserID: user.ID, ReauthSessionID: "session-one", ExpiresAt: time.Now().Add(time.Hour)}
	if err := db.Create(&state).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.CompleteLinuxDOLogin("profile-reauth-state", "", cookie); err == nil {
		t.Fatal("missing code accepted")
	}
	var count int64
	if err := db.Model(&model.LoginLog{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("profile reauthentication logged as login: %d %v", count, err)
	}
}

func TestLoginLogRegistrationSource(t *testing.T) {
	s, db := newRegistrationTestService(t)
	result, err := s.Register(RegisterRequest{Username: "creator", Password: "test-password", AcceptedTerms: true, LoginContext: LoginContext{IP: "192.0.2.2", UserAgent: "test-client"}})
	if err != nil {
		t.Fatal(err)
	}
	var event model.LoginLog
	if err := db.First(&event).Error; err != nil {
		t.Fatal(err)
	}
	if event.Source != "registration" || event.Result != "success" || event.UserID == nil || *event.UserID != result.User.ID || event.IP != "192.0.2.2" {
		t.Fatalf("registration log: %#v", event)
	}
	if event.SessionRef == "" || strings.Contains(result.Session, event.SessionRef) {
		t.Fatal("session ref exposes cookie identifier")
	}
}

func TestPhonePasswordLogin(t *testing.T) {
	s, db, user, _ := newProfileTestService(t)
	const phone = "+8613800000000"
	if err := db.Model(user).Update("phone", phone).Error; err != nil {
		t.Fatal(err)
	}
	assertUnauthorized := func(account, password string) {
		t.Helper()
		result, err := s.Login(LoginRequest{Username: account, Password: password})
		var appErr *kernel.AppError
		if result != nil || !errors.As(err, &appErr) || appErr.Status != 401 {
			t.Fatalf("Login(%q) result = %v, err = %v", account, result != nil, err)
		}
	}
	assertUnauthorized(phone, "old-password")
	if err := db.Model(user).Update("phone_verified_at", time.Now()).Error; err != nil {
		t.Fatal(err)
	}
	assertUnauthorized(phone, "wrong-password")
	assertUnauthorized(phone, "")
	for _, account := range []string{phone, "13800000000"} {
		subject, err := s.LoginRateLimitSubject(account)
		if err != nil || subject != "user:"+user.ID {
			t.Fatalf("LoginRateLimitSubject(%q) = %q, %v", account, subject, err)
		}
		result, err := s.Login(LoginRequest{Username: account, Password: "old-password"})
		if err != nil || result.User.ID != user.ID {
			t.Fatalf("Login(%q) failed: %v", account, err)
		}
	}
}

func TestLegacyVerificationLoginPolicyCannotIssueTicket(t *testing.T) {
	s, db, _, _ := newProfileTestService(t)
	if err := db.Create(&model.SystemSetting{Key: authPolicyKey, ValueJSON: `{"smsLogin":true,"emailLogin":true}`}).Error; err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"email", "sms"} {
		ticket, err := s.StartVerification(context.Background(), nil, VerificationRequest{Purpose: "login", Method: method})
		var appErr *kernel.AppError
		if ticket != nil || !errors.As(err, &appErr) || appErr.Status != 403 {
			t.Fatalf("login verification %q was not rejected: %v", method, err)
		}
	}
}
