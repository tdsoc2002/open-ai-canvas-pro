package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

func TestMediaRecoveryRawBeforeDecode(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	cp := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: "result-" + newID(), MIMEType: "image/png", Reference: protocol.MediaReference{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t))}}}}
	if err := s.stashPendingMediaCheckpoint(task, cp); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.mediaTempPath(cp.Items[0].TempName)); !os.IsNotExist(err) {
		t.Fatal("fixture already decoded")
	}
	restarted := &Service{repo: s.repo, dataDir: s.dataDir}
	if err := restarted.restorePendingMediaCheckpoint(task); err != nil {
		t.Fatal(err)
	}
	stored, err := restarted.decodeMediaCheckpoint(task)
	if err != nil || stored.Items[0].Reference.DataURL != "" {
		t.Fatal("inline contents persisted to database", err)
	}
	if _, err := restarted.resumeTaskMedia(t.Context(), task); err != nil {
		t.Fatal(err)
	}
}

func TestMediaRecoveryIndependentPartial(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	task.ProjectID = "canvas"
	task.SubmissionHash = "accepted"
	task.InputJSON = `{"mode":"image","metadata":{"serverDelivery":true,"nodeId":"n"}}`
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	cp := &mediaCheckpoint{Mode: "image", StartedAt: time.Now()}
	good := protocol.MediaReference{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t))}
	if err := s.stageProtocolMediaReferences(context.Background(), task, cp, []protocol.MediaReference{good, {DataURL: "data:image/png;base64,%%%"}, good}); err != nil {
		t.Fatal(err)
	}
	_, err := s.materializeTaskMedia(t.Context(), task, providerConfig{}, cp)
	if err == nil {
		t.Fatal("missing middle image must not settle batch")
	}
	if err := s.finishTaskMediaRecovery(task, nil, err); err == nil {
		t.Fatal("incomplete batch succeeded")
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || detail.Status != model.TaskStatusFailed || detail.MediaOutputCount != 3 || len(detail.ArchivedOutputs) != 2 || detail.ArchivedOutputs[1].OutputIndex != 2 {
		t.Fatalf("partial files not visible, err=%v", err)
	}
	page, err := s.TaskHistory(task.UserID, TaskListOptions{Limit: 20, ProjectID: "canvas", MediaResultsOnly: true}, "")
	if err != nil || len(page.Tasks) != 1 || len(page.Tasks[0].ArchivedOutputs) != 2 {
		t.Fatal("missing historical recovery", err)
	}
	for _, item := range detail.ArchivedOutputs {
		if _, err := s.TaskOutputAsset(task.UserID, task.ID, item.ResourceID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.TaskOutputAsset("different", task.ID, item.ResourceID); err == nil {
			t.Fatal("cross user")
		}
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	monitor, err := s.AdminMediaDeliveries(admin, 1, 20)
	if err != nil || monitor.Alerts != 1 || len(monitor.Items) != 1 || monitor.Items[0].Phase != "archive" {
		t.Fatal("missing archive alert", monitor, err)
	}
	if err := s.AdminRetryMediaDelivery(admin, task.ID, "archive"); err != nil {
		t.Fatal(err)
	}
	if err := s.AdminRetryMediaDelivery(admin, task.ID, "archive"); err == nil {
		t.Fatal("duplicate retry")
	}
}

func TestMediaRecoveryLargeInlineJournal(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	raw := "data:image/png;base64," + strings.Repeat("ZmlsZQ==", 300000)
	cp := &mediaCheckpoint{Mode: "image", Items: []mediaCheckpointItem{{TempName: "result-" + newID(), Reference: protocol.MediaReference{DataURL: raw}}, {Reference: protocol.MediaReference{URL: "https://example.test/video"}}}}
	if err := s.stashPendingMediaCheckpoint(task, cp); err != nil {
		t.Fatal(err)
	}
	name := pendingMediaName(task)
	rec, err := s.pendingMediaRecord(name, true)
	if err != nil || rec.Checkpoint.Items[0].Reference.DataURL != raw || rec.Checkpoint.Items[1].Reference.URL == "" {
		t.Fatal("chunk restore", err)
	}
	path := filepath.Join(s.dataDir, "media-staging", name)
	stat, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, stat.Size()-16); err != nil {
		t.Fatal(err)
	}
	if err := s.restorePendingMediaCheckpoint(task); err == nil || task.MediaRecoveryJSON != "" {
		t.Fatal("truncated journal consumed")
	}
}

func TestMediaRecoveryDirectChannelAndRefundGuard(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	task.ProjectID = "canvas"
	task.SubmissionHash = "accepted"
	task.InputJSON = `{"mode":"image","metadata":{"nodeId":"original","serverDelivery":true}}`
	order := model.BillingOrder{ID: newID(), UserID: task.UserID, TaskID: task.ID, IdempotencyKey: newID(), Status: model.BillingStatusRunning}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	task.BillingOrderID = order.ID
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	input := canvasGenerationInput{Mode: "image", Metadata: map[string]any{"serverDelivery": true}}
	raw := "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t))
	_, err := archiveDirectCanvasMedia(ctx, *task, input, map[string]any{"images": []map[string]string{{"dataUrl": raw}, {"dataUrl": "data:image/png;base64,%%%"}}})
	if err == nil {
		t.Fatal("lost partial failure")
	}
	if err := s.finishTaskMediaRecovery(task, nil, err); err == nil {
		t.Fatal("expected failed batch")
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 1 {
		t.Fatal("missing partial", err)
	}
	if err := db.Model(&order).Update("status", model.BillingStatusRefunded).Error; err != nil {
		t.Fatal(err)
	}
	detail, err = s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 0 {
		t.Fatal("refunded partial exposed", err)
	}
	if err := s.AdminRetryMediaDelivery(&model.User{Role: model.UserRoleAdmin, ID: "admin"}, task.ID, "archive"); err == nil {
		t.Fatal("refunded delivery resumed")
	}
}
func TestCanvasDeliveryMultipleVideos(t *testing.T) {
	s, db, task, raw := stagedDeliveryFixture(t, "video", 3, strings.Replace(waitingCanvasNode, "image", "video", 1))
	if err := s.saveTaskCompletionWithinStorageQuota(task, raw, nil, false); err != nil {
		t.Fatal(err)
	}
	if len(archivedTaskOutputs(*task)) != 3 {
		t.Fatal("lost videos")
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), *task.CompletedAt); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed {
		t.Fatal(job, err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	nodes, err := deliveryNodes(project.PayloadJSON)
	if err != nil || len(nodes) != 3 {
		t.Fatal("expected three video nodes", err)
	}
	if _, _, err := s.deliverCanvasTask(s.repo, job); err != nil {
		t.Fatal(err)
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 3 {
		t.Fatal("missing videos", err)
	}
	for _, item := range detail.ArchivedOutputs {
		id := "original"
		if item.OutputIndex > 0 {
			id = deliverySiblingID("video", task.ID, item.OutputIndex)
		}
		if nodes[id].Metadata["storageKey"] != "resource:"+item.ResourceID {
			t.Fatal("wrong output position")
		}
	}
}

func TestCanvasDeliveryAdminMonitor(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	if err := db.Model(&model.CanvasTaskDelivery{}).Where("task_id=?", task.ID).Updates(map[string]any{"state": "recoverable", "reason": "membership"}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.AdminMediaDeliveries(&model.User{}, 1, 20); err == nil {
		t.Fatal("non-admin read")
	}
	if err := s.AdminRetryMediaDelivery(&model.User{}, task.ID, "canvas"); err == nil {
		t.Fatal("non-admin write")
	}
	actor := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	page, err := s.AdminMediaDeliveries(actor, 1, 20)
	if err != nil || len(page.Items) != 1 || page.Total != 1 || page.Alerts != 1 {
		t.Fatal(page, err)
	}
	raw, _ := json.Marshal(page)
	if strings.Contains(string(raw), "prompt") || strings.Contains(string(raw), "userId") {
		t.Fatal("monitor leaked content")
	}
	if err := s.AdminRetryMediaDelivery(actor, task.ID, "canvas"); err != nil {
		t.Fatal(err)
	}
	if err := s.AdminRetryMediaDelivery(actor, task.ID, "canvas"); err == nil {
		t.Fatal("duplicate rerun")
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	page, err = s.AdminMediaDeliveries(actor, 1, 20)
	if err != nil || page.Total != 0 {
		t.Fatal(page, err)
	}
	if !permanentCanvasFailure("membership", repository.ErrTeamWalletForbidden) || permanentCanvasFailure("membership", errors.New("database down")) {
		t.Fatal("wrong retry classification")
	}
}

func TestMediaRecoveryLongOutage(t *testing.T) {
	task := &model.Task{Type: "canvas_image", ProjectID: "canvas"}
	cp := &mediaCheckpoint{StartedAt: time.Now().Add(-48 * time.Hour), RetryStage: "upload", Attempts: 50}
	failure := &mediaRecoveryError{stage: "upload", retryable: true}
	if d, ok := mediaRetryDelay(task, cp, failure); !ok || d != time.Hour {
		t.Fatal("lost durable upload")
	}
	failure.stage = "register"
	if d, ok := mediaRetryDelay(task, cp, failure); !ok || d != 15*time.Second {
		t.Fatal("did not restart registration budget")
	}
	failure.stage = "download"
	cp.RetryStage = "download"
	cp.RetrySince = cp.StartedAt
	if _, ok := mediaRetryDelay(task, cp, failure); ok {
		t.Fatal("expired links retrying forever")
	}
}
