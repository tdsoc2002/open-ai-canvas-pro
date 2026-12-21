package repository

import (
	"errors"
	"testing"
	"time"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestTaskLeaseFencesExpiredAndReclaimedWriters(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}, &model.TaskResourceReference{}, &model.Result{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.Task{ID: "task", UserID: "user", Status: model.TaskStatusQueued}).Error; err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	old, err := repo.ClaimNextTask("worker:attempt-a", time.Minute)
	if err != nil || old == nil {
		t.Fatalf("claim: %v %v", old, err)
	}
	if err := db.Model(&model.Task{}).Where("id = ?", old.ID).Update("lease_expires_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.RenewTaskLease(old.ID, old.LeaseOwner, time.Minute); err == nil {
		t.Fatal("expired owner resurrected")
	}
	if err := repo.DeferRunningTaskForProviderPoll(old.ID, old.LeaseOwner, "poll", time.Minute); !errors.Is(err, ErrTaskStateConflict) {
		t.Fatalf("expired owner deferred task: %v", err)
	}
	current, err := repo.ClaimNextTask("worker:attempt-b", time.Minute)
	if err != nil || current == nil {
		t.Fatalf("reclaim: %v %v", current, err)
	}
	for _, owner := range []string{old.LeaseOwner, ""} {
		if err := repo.UpdateTaskProgressForLease(old.ID, owner, "stale", 90); !errors.Is(err, ErrTaskStateConflict) {
			t.Fatalf("stale progress: %v", err)
		}
		updated, err := repo.UpdateTaskTerminalState(old.ID, owner, model.TaskStatusRunning, model.TaskStatusFailed, "stale", "", time.Now())
		if err != nil || updated {
			t.Fatalf("stale terminal: %v %v", updated, err)
		}
	}
	old.Status = model.TaskStatusSucceeded
	if err := repo.SaveTaskCompletion(old, model.TaskStatusRunning, []model.Result{{ID: "stale"}}); !errors.Is(err, ErrTaskStateConflict) {
		t.Fatalf("stale completion: %v", err)
	}
	var count int64
	for _, table := range []any{&model.Result{}} {
		if err := db.Model(table).Count(&count).Error; err != nil || count != 0 {
			t.Fatalf("stale related row persisted: %d %v", count, err)
		}
	}
	if err := repo.RenewTaskLease(current.ID, current.LeaseOwner, time.Minute); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTaskProgressForLease(current.ID, current.LeaseOwner, "current", 60); err != nil {
		t.Fatal(err)
	}
	next := time.Now().Add(time.Minute)
	current.ProviderRequestID, current.PollStage, current.NextPollAt = "provider-1", "accepted", &next
	if err := repo.UpdateTaskProviderState(current.ID, current.RouteRun, current.ProviderRequestID, current.PollStage, current.NextPollAt); err != nil {
		t.Fatal(err)
	}
	current.Status = model.TaskStatusSucceeded
	registrationErr := errors.New("registration failed")
	if err := repo.SaveTaskCompletionWithRegistration(current, model.TaskStatusRunning, nil, func(*Repository) error {
		return registrationErr
	}); !errors.Is(err, registrationErr) {
		t.Fatalf("registration rollback: %v", err)
	}
	running, err := repo.Task(current.ID)
	if err != nil || running.Status != model.TaskStatusRunning || running.LeaseOwner != "worker:attempt-b" || running.NextPollAt == nil || current.LeaseOwner != running.LeaseOwner {
		t.Fatalf("rollback lost running lease: %v %v", running, err)
	}
	if err := repo.SaveTaskCompletion(current, model.TaskStatusRunning, []model.Result{{ID: "valid", TaskID: current.ID}}); err != nil {
		t.Fatal(err)
	}
	stored, err := repo.Task(current.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, task := range []*model.Task{current, stored} {
		if task.Status != model.TaskStatusSucceeded || task.LeaseOwner != "" || task.LeaseExpiresAt != nil || task.NextPollAt != nil || task.ProviderRequestID != "provider-1" {
			t.Fatalf("completion kept scheduler state or lost receipt: %+v", task)
		}
	}
}

func TestTaskLeaseTerminalStopsPolling(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	next := time.Now().Add(time.Minute)
	for _, id := range []string{"failure", "diagnostic", "cancel"} {
		task := model.Task{ID: id, UserID: "user", Status: model.TaskStatusRunning, LeaseOwner: "worker", LeaseExpiresAt: &next, NextPollAt: &next, ProviderRequestID: "provider-1"}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		var updated bool
		switch id {
		case "failure":
			updated, err = repo.UpdateTaskTerminalState(id, task.LeaseOwner, task.Status, model.TaskStatusFailed, "failed", "", time.Now())
		case "diagnostic":
			task.Status = model.TaskStatusFailed
			updated, err = repo.UpdateTaskTerminalDiagnostic(&task, time.Now())
		case "cancel":
			updated, err = repo.CancelTaskIfStatus(task.UserID, id, task.Status, time.Now())
		}
		if err != nil || !updated {
			t.Fatalf("%s terminal update: %v %v", id, updated, err)
		}
		stored, err := repo.Task(id)
		if err != nil || stored.LeaseOwner != "" || stored.LeaseExpiresAt != nil || stored.NextPollAt != nil || stored.ProviderRequestID != "provider-1" {
			t.Errorf("%s kept scheduler state or lost receipt: %+v %v", id, stored, err)
		}
	}
}

func TestRequeuedTaskKeepsOnlySameRunReceipt(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	next := time.Now().Add(time.Minute)
	task := model.Task{ID: "task", Status: model.TaskStatusRunning, RouteRun: 2, LeaseOwner: "worker", LeaseExpiresAt: &next}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.RequeueTaskForModel(task.ID, task.LeaseOwner); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTaskProviderState(task.ID, task.RouteRun, "same-run", "accepted", &next); err != nil {
		t.Fatal(err)
	}
	if err := repo.UpdateTaskProviderState(task.ID, task.RouteRun-1, "previous-run", "accepted", &next); err != nil {
		t.Fatal(err)
	}
	stored, err := repo.Task(task.ID)
	if err != nil || stored.Status != model.TaskStatusQueued || stored.ProviderRequestID != "same-run" || stored.NextPollAt != nil {
		t.Fatalf("wrong receipt or scheduling state after requeue: %+v %v", stored, err)
	}
}

func TestLateProviderReceiptDoesNotRestartTerminalPolling(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Task{}); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	next := time.Now().Add(time.Minute)
	for _, status := range []model.TaskStatus{model.TaskStatusSucceeded, model.TaskStatusFailed, model.TaskStatusCancelled} {
		task := model.Task{ID: string(status), UserID: "user", Status: status}
		if err := db.Create(&task).Error; err != nil {
			t.Fatal(err)
		}
		if status == model.TaskStatusCancelled {
			if err := repo.ClaimTaskProviderCancellation(task.UserID, task.ID, time.Now()); err != nil {
				t.Fatal(err)
			}
		}
		if err := repo.UpdateTaskProviderState(task.ID, task.RouteRun, "receipt", "accepted", &next); err != nil {
			t.Fatal(err)
		}
		if err := repo.UpdateTaskProviderState(task.ID, task.RouteRun, "", "poll", &next); err != nil {
			t.Fatal(err)
		}
		stored, err := repo.Task(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if stored.Status != status || stored.ProviderRequestID != "receipt" || stored.NextPollAt != nil {
			t.Errorf("%s after late receipt: status=%s receipt=%q poll=%v", status, stored.Status, stored.ProviderRequestID, stored.NextPollAt)
		}
		if status == model.TaskStatusCancelled && (stored.ProviderCancelStatus != model.ProviderCancelStatusRequested || stored.ProviderCancelNextCheckAt == nil) {
			t.Error("missing cancellation reconciliation")
		}
	}
}
