package app

import (
	"context"
	"errors"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestMediaSaveSlotsSeparateModesAndRespectLiveLimits(t *testing.T) {
	var slots mediaSaveSlots
	policy := defaultRuntimePolicy().Task
	policy.VideoSaveConcurrency = 1
	acquire := func(mode string) func() {
		t.Helper()
		release, err := slots.tryAcquire(mode, "channel-1", policy)
		if err != nil {
			t.Fatal(err)
		}
		return release
	}
	first := acquire("video")
	if _, err := slots.tryAcquire("video", "channel-1", policy); !errors.Is(err, errMediaRecoveryBusy) {
		t.Fatalf("video limit not enforced: %v", err)
	}
	for _, mode := range []string{"image", "audio"} {
		for range 3 {
			t.Cleanup(acquire(mode))
		}
	}
	policy.VideoSaveConcurrency = 2
	second := acquire("video")
	policy.VideoSaveConcurrency = 1
	first()
	if _, err := slots.tryAcquire("video", "channel-1", policy); !errors.Is(err, errMediaRecoveryBusy) {
		t.Fatalf("in-flight video lost after lowering limit: %v", err)
	}
	second()
	t.Cleanup(acquire("video"))
}

func TestVideoArchiveChannelCapAndReserve(t *testing.T) {
	var slots mediaSaveSlots
	policy := RuntimeTaskPolicy{VideoSaveConcurrency: 48, VideoSaveChannelConcurrency: 32}
	acquire := func(channel string, count int) {
		t.Helper()
		for range count {
			release, err := slots.tryAcquire("video", channel, policy)
			if err != nil {
				t.Fatalf("channel %s rejected at %d: %v", channel, slots.video, err)
			}
			t.Cleanup(release)
		}
	}
	expectBusy := func(channel string) {
		t.Helper()
		if _, err := slots.tryAcquire("video", channel, policy); !errors.Is(err, errMediaRecoveryBusy) {
			t.Fatalf("channel %s admitted at %d: %v", channel, slots.video, err)
		}
	}
	acquire("a", 32)
	expectBusy("a")
	acquire("b", 10)
	expectBusy("b")
	acquire("c", 4)
	expectBusy("c")
	acquire("d", 2)
	expectBusy("e")
}

func TestRuntimeConcurrencySettingPersistsAndChannelOverrideWins(t *testing.T) {
	t.Setenv("REDIS_URL", "")
	t.Setenv("CANVAS_WORKER_CONCURRENCY", "3")
	t.Setenv("CANVAS_CHANNEL_CONCURRENCY", "3")
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if sqlDB, err := db.DB(); err == nil {
		sqlDB.SetMaxOpenConns(1)
	}
	if err := db.AutoMigrate(&model.SystemSetting{}, &model.AdminAuditEvent{}, &model.ModelChannel{}); err != nil {
		t.Fatal(err)
	}
	svc := New(repository.New(db), t.TempDir())
	actor := &model.User{ID: "admin-1", Role: model.UserRoleAdmin}
	policy := defaultRuntimePolicy()
	policy.Task.WorkerConcurrency = 8
	policy.Task.ChannelConcurrency = 6
	setting, err := svc.UpdateRuntimePolicySetting(actor, policy)
	if err != nil {
		t.Fatal(err)
	}
	if setting.Task.WorkerConcurrency != 8 || setting.Task.ChannelConcurrency != 6 {
		t.Fatalf("setting = %#v", setting)
	}

	channel := model.ModelChannel{ID: "channel-1", Scope: model.ChannelScopeSystem, Enabled: true, ConcurrencyLimit: 0}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	release, limit, err := svc.AcquireChannelSlot(context.Background(), channel.ID, "", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	release()
	if limit != 6 {
		t.Fatalf("global channel limit = %d, want 6", limit)
	}

	if err := db.Model(&channel).Update("concurrency_limit", 9).Error; err != nil {
		t.Fatal(err)
	}
	release, limit, err = svc.AcquireChannelSlot(context.Background(), channel.ID, "", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	release()
	if limit != 9 {
		t.Fatalf("overridden channel limit = %d, want 9", limit)
	}
}
