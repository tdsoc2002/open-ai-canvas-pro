package repository

import (
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestSettleVideoEnhancementUsesOutputTierAndMilliseconds(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:finance-video-enhancement?mode=memory&cache=shared"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.CreditAccount{}, &model.BillingOrder{}, &model.CreditLedgerEntry{}); err != nil {
		t.Fatal(err)
	}
	account := model.CreditAccount{UserID: "video-user", AvailableMicrocredits: 5_000_000, ReservedMicrocredits: 2_000_000}
	if err := db.Create(&account).Error; err != nil {
		t.Fatal(err)
	}
	order := model.BillingOrder{
		ID: "video-order", UserID: account.UserID, IdempotencyKey: "video-attempt", Capability: "video", BillingMode: "per_second",
		UnitPriceMicrocredits: 1_000_000, MultiplierBasisPoints: 10_000, Quantity: 2, PriceTierID: "quoted-tier",
		AmountMicrocredits: 2_000_000, ReservedAmountMicrocredits: 2_000_000, Status: model.BillingStatusRunning, RoundChargeToCent: true,
	}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	rate := model.VideoEnhancementRate{
		TierID: "output-tier", Selector: map[string]string{"vquality": "1080p", "fpsBand": "le60"},
		UnitPriceMicrocredits: 2_000_000, MultiplierBasisPoints: 10_000, CostConfigured: true, CostPerSecond: 50_000,
	}
	repo := New(db)
	for range 2 {
		if err := repo.SettleVideoEnhancementOrder(order.ID, "request", 1_250, rate); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.First(&order, "id = ?", order.ID).Error; err != nil {
		t.Fatal(err)
	}
	if order.Status != model.BillingStatusSettled || order.PriceTierID != rate.TierID || order.ActualAmountMicrocredits != 2_500_000 || order.CostQuantity != 1_250 {
		t.Fatalf("unexpected settled video enhancement order: %#v", order)
	}
	if err := db.First(&account, "user_id = ?", account.UserID).Error; err != nil {
		t.Fatal(err)
	}
	if account.AvailableMicrocredits != 4_500_000 || account.ReservedMicrocredits != 0 {
		t.Fatalf("video enhancement changed the balance incorrectly: %#v", account)
	}
}
