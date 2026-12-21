package app

import (
	"strings"
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestAdminSettingsRollBackOnAuditFailure(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { sqlDB.Close() })
	if err := db.AutoMigrate(&model.SystemSetting{}, &model.AdminAuditEvent{}); err != nil {
		t.Fatal(err)
	}
	svc := New(repository.New(db), t.TempDir())
	t.Cleanup(func() { _ = svc.Close() })
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	policy := defaultRuntimePolicy()
	policy.Task.ActiveTaskLimit = 17
	if _, err := svc.UpdateRuntimePolicySetting(admin, policy); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	check := func(name string, err error) {
		t.Helper()
		if err == nil || !strings.Contains(err.Error(), "audit unavailable") {
			t.Errorf("%s: expected audit failure, got %v", name, err)
		}
	}
	_, err = svc.UpdateDrawingEngineSetting(admin, DrawingEngineSetting{DefaultEngine: DrawingEngineTldraw})
	check("drawing engine", err)
	_, err = svc.UpdateAppearance(admin, defaultAppearanceSetting())
	check("appearance", err)
	_, err = svc.UpdateFeatureAvailability(admin, FeatureAvailability{TeamsEnabled: true})
	check("availability", err)
	_, err = svc.UpdateArkPrivateAssetSetting(admin, ArkPrivateAssetSettingRequest{RealGroupLimit: 3})
	check("ark assets", err)
	_, err = svc.UpdateResponseInterceptionSetting(admin, ResponseInterceptionSetting{Enabled: true})
	check("interception", err)
	_, err = svc.UpdatePaymentSettings(admin, PaymentSettings{DefaultCurrency: "CNY"})
	check("payment", err)
	_, err = svc.UpdateCreditPolicy(admin, defaultCreditPolicy())
	check("credit policy", err)
	_, err = svc.UpdateBillingAutoRefundSetting(admin, BillingAutoRefundSetting{Enabled: false})
	check("auto refund", err)
	_, err = svc.UpdateReferralSetting(admin, defaultReferralSetting())
	check("referral", err)
	var keys []string
	if err := db.Model(&model.SystemSetting{}).Pluck("key", &keys).Error; err != nil {
		t.Fatal(err)
	}
	if len(keys) != 1 || keys[0] != "runtime_policy" {
		t.Errorf("settings committed without audit: %v", keys)
	}
	policy.Task.ActiveTaskLimit = 18
	_, err = svc.UpdateRuntimePolicySetting(admin, policy)
	check("runtime policy", err)
	before, err := svc.AdminRuntimePolicySetting(admin)
	if err != nil || !before.Configured || before.Task.ActiveTaskLimit != 17 {
		t.Errorf("failed change replaced existing policy: %+v, %v", before, err)
	}
	_, err = svc.ResetRuntimePolicySetting(admin)
	check("runtime reset", err)
	after, err := svc.AdminRuntimePolicySetting(admin)
	if err != nil || !after.Configured || after.Task.ActiveTaskLimit != 17 {
		t.Errorf("failed reset deleted existing policy: %+v, %v", after, err)
	}
}
