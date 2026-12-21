package repository

import (
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"yingce/backend/internal/model"
)

func TestEcommerceKnowledgeAdminFilters(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.EcommerceKnowledgeEntry{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	expired := time.Now().UTC().Add(-time.Hour)
	if _, err := repo.InsertEcommerceKnowledgeEntries([]model.EcommerceKnowledgeEntry{
		{ID: "discount", Title: "折扣 10%", ReviewStatus: "approved", DedupHash: "one"},
		{ID: "other", Title: "折扣 100", ReviewStatus: "approved", DedupHash: "two"},
		{ID: "expired", Title: "过期活动", ReviewStatus: "approved", DedupHash: "three", ValidUntil: &expired},
		{ID: "pending", Title: "待审核", ReviewStatus: "pending", DedupHash: "four"},
	}); err != nil {
		t.Fatal(err)
	}
	_, valid, err := repo.EcommerceKnowledgeCounts()
	if err != nil || valid != 2 {
		t.Fatalf("valid count=%d, err=%v", valid, err)
	}
	for _, tc := range []struct {
		keyword string
		status  string
		want    int64
	}{{"", "approved", valid}, {"10%", "approved", 1}, {"", "pending", 1}, {"", "", 4}} {
		items, total, err := repo.EcommerceKnowledgeEntryPage(tc.keyword, tc.status, 1, 20)
		if err != nil || total != tc.want || int64(len(items)) != tc.want {
			t.Errorf("keyword=%q status=%q: total=%d rows=%d want=%d err=%v", tc.keyword, tc.status, total, len(items), tc.want, err)
		}
	}
}
