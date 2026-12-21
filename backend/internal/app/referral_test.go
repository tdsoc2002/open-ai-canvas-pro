package app

import (
	"encoding/json"
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/payment"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func newReferralTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file:"+t.Name()+"?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.User{}, &model.SystemSetting{}, &model.ReferralProfile{}, &model.ReferralBinding{}, &model.ReferralCommission{}, &model.PaymentOrder{}, &model.CreditAccount{}, &model.CreditLedgerEntry{}); err != nil {
		t.Fatal(err)
	}
	return &Service{repo: repository.New(db)}, db
}

func saveReferralTestSetting(t *testing.T, db *gorm.DB, setting ReferralSetting) {
	t.Helper()
	encoded, _ := json.Marshal(setting)
	if err := db.Save(&model.SystemSetting{Key: referralSettingKey, ValueJSON: string(encoded)}).Error; err != nil {
		t.Fatal(err)
	}
}

func TestReferralBindAndCommissionIsIdempotent(t *testing.T) {
	s, db := newReferralTestService(t)
	saveReferralTestSetting(t, db, ReferralSetting{Enabled: true, Mode: ReferralModeAll, CommissionRateBasisPoints: 1_000})
	inviter := &model.User{ID: "inviter", Username: "inviter", DisplayName: "推广者", Role: model.UserRoleUser, Status: model.UserStatusActive}
	invitee := &model.User{ID: "invitee", Username: "invitee", DisplayName: "新用户", Role: model.UserRoleUser, Status: model.UserStatusActive}
	if err := db.Create([]*model.User{inviter, invitee}).Error; err != nil {
		t.Fatal(err)
	}
	overview, err := s.ReferralOverview(inviter)
	if err != nil {
		t.Fatal(err)
	}
	if len(overview.Code) != referralCodeLength {
		t.Fatalf("unexpected code %q", overview.Code)
	}
	if overview.Stats.OrderAmounts == nil || len(overview.Stats.OrderAmounts) != 0 {
		t.Fatalf("expected an empty amount list before any commissions: %+v", overview.Stats)
	}
	s.bindReferral(invitee.ID, " "+overview.Code+" ")
	s.bindReferral(inviter.ID, overview.Code) // 自己的码不能绑定自己
	order := &model.PaymentOrder{ID: "order-1", UserID: invitee.ID, Status: model.PaymentOrderPending, ProviderID: "fixture", MerchantOrderNo: "order-1", ProductKind: model.TopupProductKindCredits, Currency: "CNY", AmountFen: 1000, ChargeCurrency: "CNY", ChargeAmountFen: 1000, CreditsMicrocredits: 100 * CreditScale}
	if err := db.Create(order).Error; err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := s.applyPaymentResult(order.ProviderID, payment.Result{Paid: true, MerchantOrderNo: order.MerchantOrderNo, ProviderTradeNo: "paid-1", AmountFen: order.AmountFen, Currency: "CNY"}); err != nil {
			t.Fatal(err)
		}
	}
	var account model.CreditAccount
	if err := db.First(&account, "user_id = ?", inviter.ID).Error; err != nil {
		t.Fatal(err)
	}
	if account.AvailableMicrocredits != 10*CreditScale {
		t.Fatalf("commission = %d, want %d", account.AvailableMicrocredits, 10*CreditScale)
	}
	stats, err := s.ReferralOverview(inviter)
	if err != nil {
		t.Fatal(err)
	}
	if stats.Stats.InviteeCount != 1 || stats.Stats.CommissionCount != 1 || stats.Stats.PaidInviteeCount != 1 || stats.Stats.CommissionMicrocredits != 10*CreditScale {
		t.Fatalf("unexpected stats %#v", stats.Stats)
	}
	if amounts := stats.Stats.OrderAmounts; len(amounts) != 1 || amounts[0].Currency != "CNY" || amounts[0].AmountFen == nil || *amounts[0].AmountFen != 1000 {
		t.Fatalf("unexpected referral order amounts: %+v", amounts)
	}
	invitees, err := s.ReferralInvitees(inviter, 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(invitees.Invitees) != 1 || invitees.Invitees[0].Name != "新**" {
		t.Fatalf("invitee name must be masked: %#v", invitees.Invitees)
	}
	var ledger model.CreditLedgerEntry
	if err := db.First(&ledger, "user_id = ? AND type = ?", inviter.ID, model.CreditLedgerReferral).Error; err != nil {
		t.Fatal(err)
	}
	if ledger.AvailableAfterMicrocredits != 10*CreditScale {
		t.Fatalf("ledger after = %d", ledger.AvailableAfterMicrocredits)
	}
}

func TestReferralAssignedModeRequiresPromoter(t *testing.T) {
	s, db := newReferralTestService(t)
	saveReferralTestSetting(t, db, ReferralSetting{Enabled: true, Mode: ReferralModeAssigned, CommissionRateBasisPoints: 2_000})
	normal := &model.User{ID: "normal", Username: "normal", Status: model.UserStatusActive}
	promoter := &model.User{ID: "promoter", Username: "promoter", Status: model.UserStatusActive, IsPromoter: true}
	invitee := &model.User{ID: "invitee", Username: "invitee", Status: model.UserStatusActive}
	if err := db.Create([]*model.User{normal, promoter, invitee}).Error; err != nil {
		t.Fatal(err)
	}
	if available, _ := s.ReferralAvailable(normal); available {
		t.Fatal("normal user must not see referral center in assigned mode")
	}
	if _, err := s.ReferralOverview(normal); err == nil {
		t.Fatal("normal user overview must be forbidden")
	}
	overview, err := s.ReferralOverview(promoter)
	if err != nil {
		t.Fatal(err)
	}
	s.bindReferral(invitee.ID, overview.Code)
	// 推广人资格被取消后，新订单不再返佣。
	if err := db.Model(&model.User{}).Where("id = ?", promoter.ID).Update("is_promoter", false).Error; err != nil {
		t.Fatal(err)
	}
	order := &model.PaymentOrder{ID: "order-2", UserID: invitee.ID, Status: model.PaymentOrderPending, ProviderID: "fixture", MerchantOrderNo: "order-2", ProductKind: model.TopupProductKindCredits, AmountFen: 500, Currency: "CNY", ChargeAmountFen: 500, ChargeCurrency: "CNY", CreditsMicrocredits: 50 * CreditScale}
	if err := db.Create(order).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.applyPaymentResult(order.ProviderID, payment.Result{Paid: true, MerchantOrderNo: order.MerchantOrderNo, ProviderTradeNo: "paid-2", AmountFen: order.AmountFen, Currency: "CNY"}); err != nil {
		t.Fatal(err)
	}
	var count int64
	db.Model(&model.ReferralCommission{}).Count(&count)
	if count != 0 {
		t.Fatalf("revoked promoter got %d commissions", count)
	}
}

func TestReferralReplayUsesEligibilityAndRateAtCredit(t *testing.T) {
	s, db := newReferralTestService(t)
	inviter := model.User{ID: "inviter", Username: "inviter", Status: model.UserStatusActive}
	if err := db.Create(&inviter).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ReferralBinding{InviterUserID: inviter.ID, InviteeUserID: "buyer"}).Error; err != nil {
		t.Fatal(err)
	}
	notify := func(id string) {
		t.Helper()
		_, err := s.applyPaymentResult("fixture", payment.Result{Paid: true, MerchantOrderNo: id, ProviderTradeNo: "trade-" + id, AmountFen: 700, Currency: "CNY"})
		if err != nil {
			t.Fatal(err)
		}
	}
	pay := func(id string) {
		t.Helper()
		order := &model.PaymentOrder{ID: id, UserID: "buyer", MerchantOrderNo: id, IdempotencyKey: id, ProviderID: "fixture",
			ProductKind: model.TopupProductKindCredits, AmountFen: 100, Currency: "USD", ChargeAmountFen: 700, ChargeCurrency: "CNY",
			Status: model.PaymentOrderPending, CreditsMicrocredits: 10 * CreditScale}
		if err := db.Create(order).Error; err != nil {
			t.Fatal(err)
		}
		notify(id)
	}
	setting := ReferralSetting{Mode: ReferralModeAll, CommissionRateBasisPoints: 1000}
	saveReferralTestSetting(t, db, setting)
	pay("disabled")
	setting.Enabled = true
	saveReferralTestSetting(t, db, setting)
	notify("disabled")
	// 只阻断返佣写入，买家的充值仍需立即到账。
	if err := db.Exec("CREATE TRIGGER block_commission BEFORE INSERT ON referral_commissions BEGIN SELECT RAISE(ABORT, 'commission unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	pay("pending")
	var buyer model.CreditAccount
	if err := db.First(&buyer, "user_id = ?", "buyer").Error; err != nil || buyer.AvailableMicrocredits != 20*CreditScale {
		t.Fatalf("buyer balance %d, err = %v", buyer.AvailableMicrocredits, err)
	}
	if err := db.Exec("DROP TRIGGER block_commission").Error; err != nil {
		t.Fatal(err)
	}
	setting.CommissionRateBasisPoints = 2500
	saveReferralTestSetting(t, db, setting)
	notify("pending")
	notify("pending")
	var commissions []model.ReferralCommission
	if err := db.Find(&commissions).Error; err != nil {
		t.Fatal(err)
	}
	if len(commissions) != 1 || commissions[0].PaymentOrderID != "pending" || commissions[0].RateBasisPoints != 1000 || commissions[0].CommissionMicrocredits != CreditScale {
		t.Fatalf("replays must respect the decision at credit: %+v", commissions)
	}
}

func TestReferralPaymentCallbacksPostgres(t *testing.T) {
	s, db := newProjectNameConflictPostgresService(t)
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if err := db.AutoMigrate(&model.PaymentOrder{}, &model.CreditAccount{}, &model.CreditLedgerEntry{}); err != nil {
		t.Fatal(err)
	}
	order := model.PaymentOrder{ID: "unresolved", UserID: "buyer", MerchantOrderNo: "unresolved", IdempotencyKey: "unresolved", ProviderID: "fixture",
		ProductKind: model.TopupProductKindCredits, AmountFen: 350, Currency: "USD", ChargeAmountFen: 2450, ChargeCurrency: "CNY",
		Status: model.PaymentOrderPending, CreditsMicrocredits: 10 * CreditScale}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	notify := func(id string) (*model.PaymentOrder, error) {
		return s.applyPaymentResult("fixture", payment.Result{Paid: true, MerchantOrderNo: id, ProviderTradeNo: "trade-" + id, AmountFen: 2450, Currency: "CNY"})
	}
	// 推广查询遇到 SQL 错误时，买家仍到账。稍后恢复也不能把新资格套给这笔订单。
	paid, err := notify("unresolved")
	if err != nil || paid.Status != model.PaymentOrderCredited || paid.ReferralRateBasisPoints != nil {
		t.Fatalf("payment interrupted by referral lookup failure: %v", err)
	}
	if err := db.AutoMigrate(&model.User{}, &model.SystemSetting{}, &model.ReferralProfile{}, &model.ReferralBinding{}, &model.ReferralCommission{}); err != nil {
		t.Fatal(err)
	}
	inviter := &model.User{ID: "inviter", Username: "inviter", Status: model.UserStatusActive}
	if err := db.Create(inviter).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ReferralBinding{InviterUserID: inviter.ID, InviteeUserID: "buyer"}).Error; err != nil {
		t.Fatal(err)
	}
	saveReferralTestSetting(t, db, ReferralSetting{Enabled: true, Mode: ReferralModeAll, CommissionRateBasisPoints: 1000})
	if _, err := notify("unresolved"); err != nil {
		t.Fatal(err)
	}
	order.ID, order.MerchantOrderNo, order.IdempotencyKey = "concurrent", "concurrent", "concurrent"
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 8)
	for range cap(results) {
		go func() {
			_, err := notify("concurrent")
			results <- err
		}()
	}
	for range cap(results) {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	view, err := s.ReferralOverview(inviter)
	if err != nil {
		t.Fatal(err)
	}
	stats := view.Stats
	if stats.CommissionCount != 1 || stats.CommissionMicrocredits != CreditScale || len(stats.OrderAmounts) != 1 ||
		stats.OrderAmounts[0].Currency != "USD" || stats.OrderAmounts[0].AmountFen == nil || *stats.OrderAmounts[0].AmountFen != 350 {
		t.Fatalf("unexpected concurrent payment stats: %+v", stats)
	}
	for id, want := range map[string]int64{"buyer": 20 * CreditScale, "inviter": CreditScale} {
		var account model.CreditAccount
		if err := db.First(&account, "user_id = ?", id).Error; err != nil || account.AvailableMicrocredits != want {
			t.Fatalf("balance for %s = %d, want %d, error = %v", id, account.AvailableMicrocredits, want, err)
		}
	}
}

func TestReferralOverviewGroupsCreditItemsByOriginalCurrency(t *testing.T) {
	s, db := newReferralTestService(t)
	saveReferralTestSetting(t, db, ReferralSetting{Enabled: true, Mode: ReferralModeAll, CommissionRateBasisPoints: 1000})
	inviter := &model.User{ID: "inviter", Username: "inviter", Status: model.UserStatusActive}
	if err := db.Create(inviter).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ReferralBinding{InviterUserID: inviter.ID, InviteeUserID: "buyer"}).Error; err != nil {
		t.Fatal(err)
	}
	orders := []model.PaymentOrder{
		{ID: "cny", Currency: "CNY", AmountFen: 1200},
		{ID: "usd", Currency: "USD", AmountFen: 300, ChargeCurrency: "CNY", ChargeAmountFen: 2100},
		{ID: "mixed", Currency: "USD", AmountFen: 800, ProductKind: model.TopupProductKindMixed, Items: []model.PaymentOrderItemSnapshot{
			{ProductKind: model.TopupProductKindCredits, AmountFen: 125},
			{ProductKind: model.TopupProductKindStorage, AmountFen: 675},
		}},
	}
	for i := range orders {
		order := &orders[i]
		order.UserID, order.MerchantOrderNo, order.IdempotencyKey = "buyer", order.ID, order.ID
		order.Status, order.CreditsMicrocredits = model.PaymentOrderCredited, 10*CreditScale
		order.ReferralRateBasisPoints = referralRateAtCredit(s.repo, order)
		if err := db.Create(order).Error; err != nil {
			t.Fatal(err)
		}
		s.grantReferralCommission(order)
	}
	if err := db.Create(&model.ReferralCommission{ID: "other", InviterUserID: "other", PaymentOrderID: "other-order", OrderAmountFen: 9000}).Error; err != nil {
		t.Fatal(err)
	}
	result, err := s.ReferralOverview(inviter)
	if err != nil {
		t.Fatal(err)
	}
	stats := result.Stats
	if stats.CommissionCount != 3 || stats.PaidInviteeCount != 1 || stats.CommissionMicrocredits != 3*CreditScale {
		t.Fatalf("buyer and credits must be counted across all currencies: %+v", stats)
	}
	amounts := stats.OrderAmounts
	if len(amounts) != 2 || amounts[0].Currency != "CNY" || amounts[0].AmountFen == nil || *amounts[0].AmountFen != 1200 || amounts[1].Currency != "USD" || amounts[1].AmountFen == nil || *amounts[1].AmountFen != 425 {
		t.Fatalf("expected CNY 12.00 and USD 4.25, got %+v", amounts)
	}
	page, err := s.ReferralCommissions(inviter, 1, 20)
	if err != nil || len(page.Commissions) != 3 {
		t.Fatalf("unexpected referral page: %+v, %v", page, err)
	}
	totals := map[string]int64{}
	for _, item := range page.Commissions {
		totals[item.OrderCurrency] += item.OrderAmountFen
	}
	if totals["CNY"] != 1200 || totals["USD"] != 425 {
		t.Fatalf("commission details differ from overview: %v", totals)
	}
}

func TestReferralStatsDoNotCombineOrdersWithMissingCurrency(t *testing.T) {
	s, db := newReferralTestService(t)
	if err := db.Create(&model.PaymentOrder{ID: "empty-currency"}).Error; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"empty-currency", "missing-order"} {
		if err := db.Create(&model.ReferralCommission{ID: id, PaymentOrderID: id, InviterUserID: "inviter", OrderAmountFen: 1000, CommissionMicrocredits: 15}).Error; err != nil {
			t.Fatal(err)
		}
	}
	stats, err := s.repo.ReferralStats("inviter")
	if err != nil || stats.CommissionCount != 2 || stats.CommissionMicrocredits != 30 || len(stats.OrderAmounts) != 1 || stats.OrderAmounts[0].Currency != "" || stats.OrderAmounts[0].AmountFen != nil {
		t.Fatalf("unknown currencies must retain credits without a monetary total: %+v, err = %v", stats, err)
	}
}

func TestAdminReferralCommissionsUseOrderCurrency(t *testing.T) {
	s, db := newReferralTestService(t)
	order := &model.PaymentOrder{ID: "topup", UserID: "customer", Currency: "USD", AmountFen: 1500, ChargeCurrency: "CNY", ChargeAmountFen: 10500}
	if err := db.Create(order).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ReferralCommission{ID: "commission", PaymentOrderID: order.ID, OrderAmountFen: order.AmountFen, InviteeUserID: order.UserID, InviterUserID: "inviter"}).Error; err != nil {
		t.Fatal(err)
	}
	page, err := s.AdminReferralCommissions(&model.User{ID: "admin", Role: model.UserRoleAdmin}, 1, 20)
	if err != nil || len(page.Commissions) != 1 {
		t.Fatalf("page = %+v, err = %v", page, err)
	}
	row := page.Commissions[0]
	if row.OrderCurrency != order.Currency || row.OrderAmountFen != order.AmountFen {
		t.Fatalf("commission did not preserve the order price: %+v", row)
	}
}

func TestReferralCommissionAmountAvoidsOverflow(t *testing.T) {
	if got := referralCommissionAmount(9_000_000_000_000_000, 5_000); got != 4_500_000_000_000_000 {
		t.Fatalf("got %d", got)
	}
	if got := referralCommissionAmount(12_345, 1_000); got != 1_234 {
		t.Fatalf("got %d", got)
	}
}
