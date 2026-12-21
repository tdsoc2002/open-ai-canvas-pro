package app

import (
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestAdminCreditAndRedeemWritesRequireAudit(t *testing.T) {
	db := newBulkUserTestDB(t)
	if err := db.AutoMigrate(&model.RedeemBatch{}, &model.RedeemCode{}); err != nil {
		t.Fatal(err)
	}
	svc := &Service{repo: repository.New(db), dataDir: t.TempDir()}
	admin := &model.User{ID: "admin", Username: "admin", Role: model.UserRoleAdmin}
	user := &model.User{ID: "member", Username: "member", Role: model.UserRoleUser}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	adjustment := AdminCreditAdjustmentRequest{AmountMicrocredits: CreditScale, Note: "test adjustment"}
	if _, err := svc.AdminAdjustCredits(admin, user.ID, adjustment); err != nil {
		t.Fatal(err)
	}
	req := CreateRedeemBatchRequest{Count: 2, AmountMicrocredits: CreditScale}
	created, err := svc.AdminCreateRedeemBatch(admin, req)
	if err != nil {
		t.Fatal(err)
	}
	page, err := svc.AdminRedeemCodePage(admin, created.Batch.ID, "available", 1, 20)
	if err != nil || len(page.Codes) != 2 {
		t.Fatalf("expected available codes: %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AdminAdjustCredits(admin, user.ID, adjustment); err == nil {
		t.Fatal("adjustment succeeded without audit")
	}
	account, err := svc.repo.CreditAccount(user.ID)
	if err != nil || account.AvailableMicrocredits != CreditScale {
		t.Errorf("failed adjustment changed balance: %+v %v", account, err)
	}
	if _, total, err := svc.repo.CreditLedger(user.ID, "", 10, 0); err != nil || total != 1 {
		t.Errorf("ledger count = %d, err = %v", total, err)
	}
	if _, err := svc.AdminCreateRedeemBatch(admin, req); err == nil {
		t.Fatal("batch creation succeeded without audit")
	}
	if batches, err := svc.AdminRedeemBatchPage(admin, AdminListQuery{}); err != nil || batches.Total != 1 {
		t.Errorf("failed creation left extra batch: %+v %v", batches, err)
	}
	if err := svc.AdminDisableRedeemCode(admin, created.Batch.ID, page.Codes[0].ID); err == nil {
		t.Fatal("single disable succeeded without audit")
	}
	if _, err := svc.AdminDisableRedeemBatch(admin, created.Batch.ID); err == nil {
		t.Fatal("batch disable succeeded without audit")
	}
	if page, err := svc.AdminRedeemCodePage(admin, created.Batch.ID, "available", 1, 20); err != nil || len(page.Codes) != 2 {
		t.Errorf("failed disable changed code status: %v", err)
	}
}

func TestRedeemBatchCanBeReviewedAndRecordsAuditIP(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.SystemSetting{}, &model.User{}, &model.CreditAccount{}, &model.CreditLedgerEntry{}, &model.RedeemBatch{}, &model.RedeemCode{}, &model.AdminAuditEvent{}); err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin-1", Username: "admin", DisplayName: "管理员", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	user := &model.User{ID: "user-1", Username: "alice", DisplayName: "Alice", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	svc := &Service{repo: repository.New(db), dataDir: t.TempDir()}
	created, err := svc.AdminCreateRedeemBatch(admin, CreateRedeemBatchRequest{AmountMicrocredits: CreditScale, Count: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(created.Codes) != 2 {
		t.Fatalf("created codes = %d", len(created.Codes))
	}
	page, err := svc.AdminRedeemCodePage(admin, created.Batch.ID, "", 1, 50)
	if err != nil {
		t.Fatal(err)
	}
	if !page.PlaintextAvailable || len(page.Codes) != 2 || page.Codes[0].Code == "" {
		t.Fatalf("initial code page = %#v", page)
	}
	if _, err := svc.RedeemCredits(user, created.Codes[0], "203.0.113.8"); err != nil {
		t.Fatal(err)
	}
	redeemed, err := svc.AdminRedeemCodePage(admin, created.Batch.ID, "redeemed", 1, 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(redeemed.Codes) != 1 || redeemed.Codes[0].RedeemedBy != user.ID || redeemed.Codes[0].RedeemedUsername != user.Username || redeemed.Codes[0].RedeemedIP != "203.0.113.8" || redeemed.Codes[0].RedeemedAt == nil {
		t.Fatalf("redeemed code = %#v", redeemed.Codes)
	}
}

func TestRedeemBatchOnePerUserLimit(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.SystemSetting{}, &model.User{}, &model.CreditAccount{}, &model.CreditLedgerEntry{}, &model.RedeemBatch{}, &model.RedeemCode{}, &model.AdminAuditEvent{}); err != nil {
		t.Fatal(err)
	}
	admin := &model.User{ID: "admin-1", Username: "admin", Role: model.UserRoleAdmin, Status: model.UserStatusActive}
	userA := &model.User{ID: "user-a", Username: "alice", Role: model.UserRoleUser, Status: model.UserStatusActive}
	userB := &model.User{ID: "user-b", Username: "bob", Role: model.UserRoleUser, Status: model.UserStatusActive}
	for _, record := range []*model.User{admin, userA, userB} {
		if err := db.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	svc := &Service{repo: repository.New(db), dataDir: t.TempDir()}

	limited, err := svc.AdminCreateRedeemBatch(admin, CreateRedeemBatchRequest{AmountMicrocredits: CreditScale, Count: 2, OnePerUser: true})
	if err != nil {
		t.Fatal(err)
	}
	if !limited.Batch.OnePerUser {
		t.Fatalf("expected OnePerUser=true on created batch")
	}
	if _, err := svc.RedeemCredits(userA, limited.Codes[0], "127.0.0.1"); err != nil {
		t.Fatalf("first redeem failed: %v", err)
	}
	if _, err := svc.RedeemCredits(userA, limited.Codes[1], "127.0.0.1"); err == nil {
		t.Fatalf("expected second redeem in same limited batch to be rejected")
	}
	// 第二张码未被作废，另一个账号仍可正常兑换。
	if _, err := svc.RedeemCredits(userB, limited.Codes[1], "127.0.0.1"); err != nil {
		t.Fatalf("other user should still redeem unused code: %v", err)
	}

	unlimited, err := svc.AdminCreateRedeemBatch(admin, CreateRedeemBatchRequest{AmountMicrocredits: CreditScale, Count: 2, OnePerUser: false})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RedeemCredits(userA, unlimited.Codes[0], "127.0.0.1"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RedeemCredits(userA, unlimited.Codes[1], "127.0.0.1"); err != nil {
		t.Fatalf("unlimited batch should allow multiple redemptions per user: %v", err)
	}
}
