package repository

import (
	"errors"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestChannelModelBatchCASRejectsStaleSnapshot(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, _ := db.DB()
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.ChannelModel{}, &model.ChannelModelPriceTier{}); err != nil {
		t.Fatal(err)
	}
	row := model.ChannelModel{ID: "batch", ChannelID: "channel", ModelKey: "batch", PriceVersion: 4, CapabilityVersion: 7, Description: "original"}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	for _, kind := range []string{"price", "capability", "timestamp", "channel"} {
		t.Run(kind, func(t *testing.T) {
			before := row
			switch kind {
			case "price":
				before.PriceVersion--
			case "capability":
				before.CapabilityVersion--
			case "timestamp":
				before.UpdatedAt = before.UpdatedAt.Add(-time.Microsecond)
			case "channel":
				before.ChannelID = "other"
			}
			after := before
			err := repo.Transaction(func(tx *Repository) error {
				return tx.UpdateChannelModelBatch(&before, &after, map[string]any{"description": "wrong"}, false, false)
			})
			if !errors.Is(err, ErrChannelModelPriceConflict) {
				t.Fatalf("err=%v", err)
			}
			var stored model.ChannelModel
			if err := db.First(&stored, "id = ?", row.ID).Error; err != nil {
				t.Fatal(err)
			}
			if stored.Description != "original" || !stored.UpdatedAt.Equal(row.UpdatedAt) {
				t.Fatal("stale mutation was written")
			}
		})
	}
}

func TestChannelModelEditorCannotResurrectDeletedModel(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	sqlDB.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.ModelChannel{}, &model.ChannelModel{}, &model.ChannelModelPriceTier{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.ModelChannel{ID: "channel", Scope: model.ChannelScopeSystem}).Error; err != nil {
		t.Fatal(err)
	}
	row := model.ChannelModel{ID: "deleted", ChannelID: "channel", ModelKey: "deleted", PriceVersion: 1}
	if err := db.Create(&row).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Delete(&model.ChannelModel{}, "id = ?", row.ID).Error; err != nil {
		t.Fatal(err)
	}
	row.PriceVersion++
	if err := New(db).SaveChannelModelWithPriceTiers(&row, nil); !errors.Is(err, ErrTaskStateConflict) {
		t.Fatalf("stale editor result=%v", err)
	}
	var active int64
	if err := db.Model(&model.ChannelModel{}).Where("id = ?", row.ID).Count(&active).Error; err != nil || active != 0 {
		t.Fatalf("model resurrected: count=%d err=%v", active, err)
	}
}

func TestChannelDeletionRespectsCurrentRoutesAndTasks(t *testing.T) {
	for _, test := range []struct {
		name        string
		archive     bool
		taskStatus  model.TaskStatus
		deleteGroup bool
		expectInUse bool
	}{
		{name: "current route protects channel", deleteGroup: true, expectInUse: true},
		{name: "current route protects model", expectInUse: true},
		{name: "archived route releases model", archive: true},
		{name: "queued task protects channel", archive: true, taskStatus: model.TaskStatusQueued, deleteGroup: true, expectInUse: true},
		{name: "running task protects channel", archive: true, taskStatus: model.TaskStatusRunning, deleteGroup: true, expectInUse: true},
		{name: "historical references allow deletion", archive: true, taskStatus: model.TaskStatusSucceeded, deleteGroup: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, _ := db.DB()
			sqlDB.SetMaxOpenConns(1)
			t.Cleanup(func() { _ = sqlDB.Close() })
			if err := db.AutoMigrate(&model.ModelChannel{}, &model.ChannelModel{}, &model.LogicalModel{}, &model.LogicalModelRoute{}, &model.Task{}); err != nil {
				t.Fatal(err)
			}
			channel := model.ModelChannel{ID: "channel", Scope: model.ChannelScopeSystem, Enabled: true, APIKey: "fixture"}
			logical := model.LogicalModel{ID: "model", ActiveRevisionID: "revision"}
			if test.archive {
				now := time.Now()
				logical.ArchivedAt = &now
			}
			for _, row := range []any{&channel, &model.ChannelModel{ID: "sku", ChannelID: channel.ID}, &logical, &model.LogicalModelRoute{ID: "route", ChannelModelID: "sku", LogicalModelRevisionID: logical.ActiveRevisionID}} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			if test.taskStatus != "" {
				if err := db.Create(&model.Task{ID: "task", ChannelModelID: "sku", Status: test.taskStatus}).Error; err != nil {
					t.Fatal(err)
				}
			}
			repo := New(db)
			if test.deleteGroup {
				err = repo.DeleteSystemChannel(channel.ID)
			} else {
				err = repo.DeleteChannelModel(channel.ID, "sku", time.Now())
			}
			if test.expectInUse {
				if !errors.Is(err, ErrChannelModelInUse) {
					t.Fatalf("expected in-use rejection, got %v", err)
				}
				if current, err := repo.AdminSystemChannel(channel.ID); err != nil || !current.Enabled || current.APIKey != channel.APIKey {
					t.Fatalf("rejected deletion changed channel: %v", err)
				}
			} else if err != nil {
				t.Fatalf("unexpected deletion failure: %v", err)
			}
			var stored model.ChannelModel
			if err := db.Unscoped().First(&stored, "id = ?", "sku").Error; err != nil || stored.DeletedAt.Valid == test.expectInUse {
				t.Fatalf("model soft deletion=%t, err=%v", stored.DeletedAt.Valid, err)
			}
			if _, err := repo.LogicalModelRoute("route"); err != nil {
				t.Fatalf("historical reference lost: %v", err)
			}
		})
	}
}
