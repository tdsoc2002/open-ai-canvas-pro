package database

import (
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func migrateCanvasShots(tx *gorm.DB) error {
	if err := tx.AutoMigrate(&model.CanvasShot{}, &model.CanvasCreation{}); err != nil {
		return err
	}
	m, order := tx.Migrator(), &model.BillingOrder{}
	if !m.HasTable(order) {
		return nil
	}
	if !m.HasColumn(order, "CanvasCreationID") {
		if err := m.AddColumn(order, "CanvasCreationID"); err != nil {
			return err
		}
	}
	if !m.HasIndex(order, "idx_order_canvas_creation") {
		return m.CreateIndex(order, "idx_order_canvas_creation")
	}
	return nil
}
