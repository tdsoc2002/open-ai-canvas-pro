package repository

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

func TestAgentRunLimitSerializesUnboundRootsAcrossConnections(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres"} {
		t.Run(driver, func(t *testing.T) {
			a, b := agentLifecycleRepositories(t, driver)
			start, results := make(chan struct{}), make(chan error, 2)
			var wg sync.WaitGroup
			for i, repo := range []*Repository{a, b} {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					results <- repo.CreateTaskWithActiveLimit(&model.Task{ID: fmt.Sprintf("root-%d", i), UserID: "user", Operation: "cloud_agent", Status: model.TaskStatusTextReplay}, 5, 1)
				}()
			}
			close(start)
			wg.Wait()
			close(results)
			accepted, rejected := 0, 0
			for err := range results {
				if err == nil {
					accepted++
				} else {
					var appErr *kernel.AppError
					if !errors.As(err, &appErr) || appErr.Code != kernel.CodeQuotaExceeded {
						t.Fatalf("unexpected admission error: %v", err)
					}
					rejected++
				}
			}
			if accepted != 1 || rejected != 1 {
				t.Fatalf("accepted=%d rejected=%d", accepted, rejected)
			}
			if err := b.CreateTaskWithActiveLimit(&model.Task{ID: "other-user-root", UserID: "other", Operation: "cloud_agent", Status: model.TaskStatusTextReplay}, 5, 1); err != nil {
				t.Fatalf("other account blocked: %v", err)
			}
			var task model.Task
			if err := a.db.First(&task, "user_id = ?", "user").Error; err != nil {
				t.Fatal(err)
			}
			for _, state := range []struct {
				status  string
				cleanup bool
			}{{"waiting_approval", false}, {"completed", true}, {"completed", false}} {
				if err := a.db.Save(&model.CloudAgentExecution{ID: task.ID, UserID: "user", Status: state.status, CleanupPending: state.cleanup}).Error; err != nil {
					t.Fatal(err)
				}
				err := b.CreateTaskWithActiveLimit(&model.Task{ID: "next", UserID: "user", Operation: "cloud_agent", Status: model.TaskStatusTextReplay}, 5, 1)
				if wantAllowed := state.status == "completed" && !state.cleanup; (err == nil) != wantAllowed {
					t.Fatalf("state=%+v err=%v", state, err)
				}
			}
		})
	}
}

func TestAgentStorageCountsLegacyDataAndTransactionalDeltas(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres"} {
		t.Run(driver, func(t *testing.T) {
			repo, _ := agentLifecycleRepositories(t, driver)
			run := &model.CloudAgentExecution{ID: "run", UserID: "user", Revision: 1, Status: "running", CheckpointVersion: 2, StateJSON: `{"note":"旧状态"}`, EventCount: 1, MessageCount: 1,
				Journal:    []model.CloudAgentEventRecord{{RunID: "run", UserID: "user", Sequence: 1, EventJSON: `{"seq":1}`}},
				Transcript: []model.CloudAgentMessageRecord{{RunID: "run", UserID: "user", Kind: "canonical", Sequence: 1, MessageJSON: `{"text":"旧消息较长"}`}},
			}
			// Existing rows precede the new ledger, as on an upgrade.
			if err := repo.db.Create(run).Error; err != nil {
				t.Fatal(err)
			}
			if err := repo.db.Create(&model.CloudAgentCanvasMutation{ID: "undo", RunID: "run", UserID: "user", BeforeJSON: `{"old":true}`}).Error; err != nil {
				t.Fatal(err)
			}
			assertMeasured := func() {
				t.Helper()
				measured, err := repo.agentPayloadBytes("user")
				if err != nil {
					t.Fatal(err)
				}
				accounted, err := repo.AgentStoredBytes("user")
				if err != nil || accounted != measured || accounted == 0 {
					t.Fatalf("accounted=%d measured=%d err=%v", accounted, measured, err)
				}
			}
			assertMeasured()
			session := &model.CloudAgentPiSession{RunID: "run", UserID: "user", SessionJSONL: "原生会话\n"}
			if err := repo.SaveCloudAgentPiSession(session, 0); err != nil {
				t.Fatal(err)
			}
			assertMeasured()
			if err := repo.SaveCloudAgentPiSession(session, 0); !errors.Is(err, gorm.ErrRecordNotFound) {
				t.Fatalf("duplicate initial snapshot: %v", err)
			}
			assertMeasured()
			if err := repo.MutateCloudAgent("user", "run", 1, func(current *model.CloudAgentExecution, _ *Repository) error {
				current.StateJSON = `{"new":true}`
				current.Journal = append(current.Journal, model.CloudAgentEventRecord{RunID: "run", UserID: "user", Sequence: 2, EventJSON: `{"seq":2}`})
				current.EventCount = 2
				current.Transcript[0].MessageJSON = `{}`
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			assertMeasured()
			if err := repo.EnsureCloudAgent(run); err != nil {
				t.Fatal(err)
			}
			assertMeasured()
			if used, err := repo.AgentStoredBytes("other"); err != nil || used != 0 {
				t.Fatalf("cross-account storage: %d %v", used, err)
			}
		})
	}
}

func TestAgentStorageWritesAllowGrowthAndCancellation(t *testing.T) {
	repo, other := agentLifecycleRepositories(t, "sqlite")
	run := &model.CloudAgentExecution{ID: "run", UserID: "user", Revision: 1, Status: "waiting_approval", CheckpointVersion: 2, StateJSON: `{}`}
	if err := repo.EnsureCloudAgent(run); err != nil {
		t.Fatal(err)
	}
	// Seed the former accounting boundary without allocating a large fixture.
	if err := repo.db.Model(&model.AgentStorageUsage{}).Where("user_id = ?", "user").Update("stored_bytes", model.DefaultAgentHistoryMB<<20-1).Error; err != nil {
		t.Fatal(err)
	}
	for i, writer := range []*Repository{repo, other} {
		if err := writer.SaveCloudAgentPiSession(&model.CloudAgentPiSession{RunID: fmt.Sprintf("session-%d", i), UserID: "user", SessionJSONL: "x"}, 0); err != nil {
			t.Fatalf("snapshot %d: %v", i, err)
		}
	}
	var sessions int64
	if err := repo.db.Model(&model.CloudAgentPiSession{}).Where("user_id = ?", "user").Count(&sessions).Error; err != nil || sessions != 2 {
		t.Fatalf("snapshots=%d err=%v", sessions, err)
	}
	if err := repo.MutateCloudAgent("user", "run", 1, func(current *model.CloudAgentExecution, _ *Repository) error {
		current.StateJSON = `{"larger":true}`
		return nil
	}); err != nil {
		t.Fatalf("history growth blocked: %v", err)
	}
	stored, err := repo.CloudAgent("user", "run")
	if err != nil || stored.Revision != 2 || stored.StateJSON != `{"larger":true}` {
		t.Fatalf("checkpoint not committed: %+v %v", stored, err)
	}
	if err := repo.MarkCloudAgentCancelled("user", "run", 2); err != nil {
		t.Fatalf("cancellation failed: %v", err)
	}
	if err := repo.SaveCloudAgentPiSession(&model.CloudAgentPiSession{RunID: "independent", UserID: "other", SessionJSONL: "x"}, 0); err != nil {
		t.Fatalf("other user write failed: %v", err)
	}
}

func TestAgentStorageIgnoresGlobalHistoryLimit(t *testing.T) {
	repo, _ := agentLifecycleRepositories(t, "sqlite")
	if err := repo.db.Create(&model.SystemSetting{Key: model.RuntimePolicySettingKey, ValueJSON: `{"resource":{"agentHistoryMB":1,"agentHistoryGlobalMB":1}}`}).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Create(&model.AgentStorageUsage{UserID: "full", StoredBytes: model.DefaultAgentHistoryMB << 20, UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Create(&model.AgentStorageUsage{UserID: "writer", StoredBytes: 0, UpdatedAt: time.Now()}).Error; err != nil {
		t.Fatal(err)
	}
	err := repo.SaveCloudAgentPiSession(&model.CloudAgentPiSession{RunID: "writer-run", UserID: "writer", SessionJSONL: "x"}, 0)
	if err != nil {
		t.Fatalf("global history limit blocked write: %v", err)
	}
	var sessionCount int64
	if err := repo.db.Model(&model.CloudAgentPiSession{}).Where("user_id = ?", "writer").Count(&sessionCount).Error; err != nil || sessionCount != 1 {
		t.Fatalf("global write committed session count=%d err=%v", sessionCount, err)
	}
}

func TestAgentStorageQuotaUsesLegacyAccountLimitOnlyForMissingPool(t *testing.T) {
	repo, _ := agentLifecycleRepositories(t, "sqlite")
	for _, test := range []struct {
		resource string
		wantMB   int64
	}{
		{`{"agentHistoryMB":50000}`, 50000},
		{`{"agentHistoryMB":256}`, model.DefaultAgentHistoryGlobalMB},
		{`{"agentHistoryMB":50000,"agentHistoryGlobalMB":70000}`, 70000},
	} {
		setting := model.SystemSetting{Key: model.RuntimePolicySettingKey, ValueJSON: `{"resource":` + test.resource + `}`}
		if err := repo.db.Save(&setting).Error; err != nil {
			t.Fatal(err)
		}
		got, err := repo.agentHistoryGlobalLimitBytes()
		if err != nil || got != test.wantMB<<20 {
			t.Fatalf("resource=%s global bytes=%d err=%v", test.resource, got, err)
		}
	}
}

func TestAgentHistoryGrowthAllowsContinuationState(t *testing.T) {
	repo, _ := agentLifecycleRepositories(t, "sqlite")
	parent := &model.CloudAgentExecution{ID: "parent", UserID: "user", ConversationID: "parent", Status: "completed", Revision: 1, StateJSON: `{}`}
	if err := repo.EnsureCloudAgent(parent); err != nil {
		t.Fatal(err)
	}
	if err := repo.db.Model(&model.AgentStorageUsage{}).Where("user_id = ?", "user").Update("stored_bytes", model.DefaultAgentHistoryMB<<20).Error; err != nil {
		t.Fatal(err)
	}
	child := &model.Task{ID: "child", UserID: "user", Operation: "cloud_agent", Status: model.TaskStatusTextReplay, InputJSON: `{"cloudAgent":{"parentId":"parent"}}`}
	if err := repo.CreateTaskWithActiveLimit(child, 5); err != nil {
		t.Fatal(err)
	}
	if err := repo.EnsureCloudAgent(&model.CloudAgentExecution{ID: child.ID, UserID: "user", ParentID: "parent", Status: "running", StateJSON: `{}`}); err != nil {
		t.Fatalf("initial checkpoint blocked: %v", err)
	}
	stored, err := repo.CloudAgent("user", child.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.MutateCloudAgent("user", child.ID, stored.Revision, func(current *model.CloudAgentExecution, _ *Repository) error {
		current.StateJSON = `{"larger":true}`
		return nil
	}); err != nil {
		t.Fatalf("checkpoint growth blocked: %v", err)
	}
}

func TestAgentHistoryCleanupSerializesWithContinuation(t *testing.T) {
	for _, driver := range []string{"sqlite", "postgres"} {
		t.Run(driver, func(t *testing.T) {
			cleaner, writer := agentLifecycleRepositories(t, driver)
			if err := cleaner.Create(&model.User{ID: "user", Username: "user"}); err != nil {
				t.Fatal(err)
			}
			if err := writer.CreateTaskWithActiveLimit(&model.Task{ID: "parent", UserID: "user", Operation: "cloud_agent", Status: model.TaskStatusTextReplay}, 5); err != nil {
				t.Fatal(err)
			}
			if err := writer.EnsureCloudAgent(&model.CloudAgentExecution{ID: "parent", UserID: "user", Status: "completed", StateJSON: `{}`}); err != nil {
				t.Fatal(err)
			}
			start, admitted := make(chan struct{}), make(chan error, 1)
			go func() {
				<-start
				admitted <- writer.CreateTaskWithActiveLimit(&model.Task{ID: "child", UserID: "user", Operation: "cloud_agent", Status: model.TaskStatusTextReplay, InputJSON: `{"cloudAgent":{"parentId":"parent"}}`}, 5)
			}()
			close(start)
			cleanupErr := cleaner.Transaction(func(tx *Repository) error {
				_, err := tx.ClearIdleAgentHistory("user")
				return err
			})
			admissionErr := <-admitted
			if cleanupErr == nil {
				if !errors.Is(admissionErr, gorm.ErrRecordNotFound) {
					t.Fatalf("child admission after cleanup: %v", admissionErr)
				}
			} else {
				var busy *kernel.AppError
				if admissionErr != nil || !errors.As(cleanupErr, &busy) || busy.Status != 409 {
					t.Fatalf("cleanup=%v, admission=%v", cleanupErr, admissionErr)
				}
			}
		})
	}
}
