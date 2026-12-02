package database

import (
	"testing"

	"gorm.io/gorm"
)

// 这些夹具只登记历史迁移，保留后续迁移需要的订单表及最少字段。
func seedHistoricalOrderTables(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := db.Exec("CREATE TABLE billing_orders (id VARCHAR(36) PRIMARY KEY, user_id VARCHAR(36), amount_microcredits BIGINT)").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TABLE payment_orders (id VARCHAR(36) PRIMARY KEY)").Error; err != nil {
		t.Fatal(err)
	}
}
