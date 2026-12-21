package app

import (
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/payment"
	"yingce/backend/internal/repository"
)

type adminConfigTestProvider struct{ payment.Provider }

func (adminConfigTestProvider) Descriptor() payment.Descriptor {
	return payment.Descriptor{ID: PaymentProviderAlipay, PluginID: PaymentPluginAlipayPage}
}

func TestAdminPaymentChangesRollBackOnAuditFailure(t *testing.T) {
	db := newBulkUserTestDB(t)
	if err := db.AutoMigrate(&model.TopupProduct{}, &model.PaymentProviderConfig{}, &model.PluginPlatformState{}); err != nil {
		t.Fatal(err)
	}
	registry, err := payment.NewRegistry(adminConfigTestProvider{})
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{repo: repository.New(db), paymentRegistry: registry, dataDir: t.TempDir()}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	req := TopupProductRequest{Name: "Starter", AmountFen: 100, CreditsMicrocredits: CreditScale, Enabled: true}
	product, err := svc.CreateTopupProduct(admin, req)
	if err != nil || product.Currency != model.PriceCurrencyUSD {
		t.Fatalf("initial product = %+v, err = %v", product, err)
	}
	settings := UpdatePaymentProviderConfigRequest{Enabled: false, CloseAfterMinutes: 30}
	if _, err := svc.UpdatePaymentProviderConfig(admin, PaymentProviderAlipay, settings); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	req.AmountFen = 200
	if _, err := svc.CreateTopupProduct(admin, req); err == nil {
		t.Fatal("creation succeeded without audit")
	}
	if _, err := svc.UpdateTopupProduct(admin, product.ID, req); err == nil {
		t.Fatal("edit succeeded without audit")
	}
	if rows, err := svc.AdminTopupProducts(admin); err != nil || len(rows) != 1 || rows[0].AmountFen != product.AmountFen {
		t.Errorf("failed changes persisted products: %+v %v", rows, err)
	}
	settings.CloseAfterMinutes = 60
	if _, err := svc.UpdatePaymentProviderConfig(admin, PaymentProviderAlipay, settings); err == nil {
		t.Fatal("provider update succeeded without audit")
	}
	if current, err := svc.repo.LatestPaymentProviderConfig(PaymentProviderAlipay); err != nil || current.Version != 1 || current.CloseAfterMinutes != 30 {
		t.Errorf("failed change created a new provider configuration, err = %v", err)
	}
}
