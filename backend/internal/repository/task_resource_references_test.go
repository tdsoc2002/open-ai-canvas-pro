package repository

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestTaskResourceReferenceLifecycle(t *testing.T) {
	db, err := gorm.Open(sqlite.Open("file:task-resource-reference?mode=memory&cache=shared&_foreign_keys=on"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	testTaskResourceReferenceLifecycle(t, db)
}

func TestTaskResourceReferenceLifecyclePostgres(t *testing.T) {
	db := ecommerceBatchTestPostgres(t)
	testTaskResourceReferenceLifecycle(t, db)
	testConcurrentTaskResourceDeletion(t, db)
}

func TestSQLiteDetachedCleanupLocksBeforeCheckingReferences(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "cleanup.db")+"?_journal_mode=WAL&_busy_timeout=0"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	resource := model.Resource{ID: "detached", UserID: "owner", Status: model.ResourceStatusReady}
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	writer, err := pool.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	// 在清理事务首次读取资源之后，用另一条连接尝试写入，避免靠计时制造竞争。
	const write = "UPDATE resources SET status = status WHERE id = 'detached'"
	var checked bool
	if err := db.Callback().Query().After("gorm:query").Register("test:cleanup_writer", func(tx *gorm.DB) {
		if checked || tx.Statement.Table != "resources" {
			return
		}
		checked = true
		if _, err := writer.ExecContext(t.Context(), write); err == nil {
			t.Error("competing write succeeded during reference checks")
		}
	}); err != nil {
		t.Fatal(err)
	}
	if err := New(db).DeleteDetachedResources([]model.Resource{resource}, nil); err != nil {
		t.Fatal(err)
	}
	if !checked {
		t.Fatal("resource query not observed")
	}
	if _, err := writer.ExecContext(t.Context(), write); err != nil {
		t.Fatalf("write lock not released after cleanup: %v", err)
	}
}

func testTaskResourceReferenceLifecycle(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	repo := New(db)
	input := model.Resource{ID: "input-resource", UserID: "owner", Status: model.ResourceStatusReady}
	output := model.Resource{ID: "result-resource", UserID: "owner", Status: model.ResourceStatusReady}
	if err := db.Create([]model.Resource{input, output}).Error; err != nil {
		t.Fatal(err)
	}
	task := model.Task{
		ID: "task", UserID: "owner", Status: model.TaskStatusSucceeded,
		InputJSON:  `{"resourceIds":["input-resource","input-resource"],"message":"unrelated-noise"}`,
		ResultJSON: `{"url":"/api/resources/result-resource/file"}`,
	}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	check := func(want map[string]string) {
		t.Helper()
		refs, err := repo.taskResourceReferences(task.UserID, []string{input.ID, output.ID, "unrelated-noise"})
		if err != nil || len(refs) != len(want) {
			t.Fatalf("references = %+v, err = %v, want %v", refs, err, want)
		}
		for _, ref := range refs {
			if want[ref.ResourceID] != ref.TaskResourceRole || ref.BlocksAssetDelete() != (ref.TaskResourceRole == model.TaskResourceInput) {
				t.Fatalf("unexpected reference or delete policy: %+v", ref)
			}
		}
	}
	both := map[string]string{input.ID: model.TaskResourceInput, output.ID: model.TaskResourceResult}
	check(both)
	if err := repo.BackfillTaskResourceReferences(50); err != nil {
		t.Fatal(err)
	}
	stored, err := repo.Task(task.ID)
	if err != nil || !stored.ResourceReferencesIndexed {
		t.Fatalf("task was not indexed: %v", err)
	}
	check(both)
	if err := repo.DeleteDetachedResources([]model.Resource{output}, nil); !errors.Is(err, ErrResourceCleanupStillReferenced) {
		t.Fatalf("cleanup recheck = %v", err)
	}
	if err := db.Model(&task).Update("result_json", "{}").Error; err != nil {
		t.Fatal(err)
	}
	stored, err = repo.Task(task.ID)
	if err != nil || stored.ResourceReferencesIndexed {
		t.Fatalf("legacy write did not invalidate index: %v", err)
	}
	check(map[string]string{input.ID: model.TaskResourceInput})
	if err := repo.BackfillTaskResourceReferences(50); err != nil {
		t.Fatal(err)
	}
	check(map[string]string{input.ID: model.TaskResourceInput})
	if err := db.Delete(&task).Error; err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&model.TaskResourceReference{}).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("task delete left %d reference rows: %v", count, err)
	}

	task = model.Task{ID: "live", UserID: "owner", Status: model.TaskStatusQueued, InputJSON: `{"resourceId":"input-resource"}`}
	if err := repo.CreateTaskWithActiveLimit(&task, 5); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&task).Update("status", model.TaskStatusFailed).Error; err != nil {
		t.Fatal(err)
	}
	retry := &model.Task{ID: task.ID, InputJSON: `{"resourceId":"result-resource"}`}
	if _, err := repo.RetryTaskWithBilling(task.UserID, retry, nil, 5); err != nil {
		t.Fatal(err)
	}
	check(map[string]string{output.ID: model.TaskResourceInput})
	if err := db.Model(&task).Update("status", model.TaskStatusRunning).Error; err != nil {
		t.Fatal(err)
	}
	completed, err := repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	completed.Status, completed.ResultJSON = model.TaskStatusSucceeded, `{"resourceId":"input-resource"}`
	if err := repo.SaveTaskCompletion(completed, model.TaskStatusRunning, nil); err != nil {
		t.Fatal(err)
	}
	check(map[string]string{input.ID: model.TaskResourceResult, output.ID: model.TaskResourceInput})
	if err := repo.DeleteDetachedResources([]model.Resource{input}, nil); !errors.Is(err, ErrResourceCleanupStillReferenced) {
		t.Fatalf("cleanup recheck after completion = %v", err)
	}
	late := &model.Task{
		ID: "render", UserID: task.UserID, Type: model.TaskTypeTimelineRender, Status: model.TaskStatusQueued,
		InputJSON: `{"storageKey":"resource:unavailable-render-input"}`,
	}
	if err := repo.CreateTaskWithActiveLimit(late, 5); err != nil {
		t.Fatalf("render input validation moved ahead of the worker: %v", err)
	}
	refs, err := repo.taskResourceReferences(task.UserID, []string{"unavailable-render-input"})
	if err != nil || len(refs) != 1 || refs[0].ID != late.ID {
		t.Fatalf("render input reference = %+v, err = %v", refs, err)
	}
}

func testConcurrentTaskResourceDeletion(t *testing.T, db *gorm.DB) {
	t.Helper()
	resource := model.Resource{ID: "concurrent-resource", UserID: "owner", Status: model.ResourceStatusReady}
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	deletion := db.Begin()
	if deletion.Error != nil {
		t.Fatal(deletion.Error)
	}
	defer deletion.Rollback()

	var deletionPID int
	if err := deletion.Raw("SELECT pg_backend_pid()").Scan(&deletionPID).Error; err != nil {
		t.Fatal(err)
	}
	if err := New(deletion).DeleteDetachedResources([]model.Resource{resource}, nil); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	task := &model.Task{
		ID: "concurrent-task", UserID: resource.UserID, Status: model.TaskStatusQueued,
		InputJSON: `{"resourceId":"concurrent-resource"}`,
	}
	writer := make(chan error, 1)
	go func() { writer <- New(db.WithContext(ctx)).CreateTaskWithActiveLimit(task, 5) }()

	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		var blocked bool
		err := db.WithContext(ctx).Raw("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid)))", deletionPID).Scan(&blocked).Error
		if err != nil {
			t.Fatal(err)
		}
		if blocked {
			break
		}
		select {
		case err := <-writer:
			t.Fatalf("task writer did not wait for deletion: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-ticker.C:
		}
	}
	if err := deletion.Commit().Error; err != nil {
		t.Fatal(err)
	}
	if err := <-writer; !errors.Is(err, ErrResourceCleanupSetChanged) {
		t.Fatalf("task wrote a reference to a deleted resource: %v", err)
	}
	if _, err := New(db).Task(task.ID); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("task write was not rolled back: %v", err)
	}
}
