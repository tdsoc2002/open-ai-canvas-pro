package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
)

func TestMediaRecoveryImageBillingAfterArchive(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	png := mediaTestPNG(t)
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		downloads.Add(1)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(png)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	order := model.BillingOrder{ID: newID(), UserID: task.UserID, TaskID: task.ID, IdempotencyKey: newID(), Status: model.BillingStatusRunning, BillingMode: "image_usage", ImagePricing: &model.ImagePricing{OutputTiers: []model.ImagePriceTier{{MaxPixels: 100, UnitPriceMicrocredits: 100}}}}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	task.BillingOrderID = order.ID
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TRIGGER billing_outage BEFORE UPDATE OF image_usage ON billing_orders BEGIN SELECT RAISE(ABORT, 'database is locked'); END").Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	media := &protocol.Result{Images: []protocol.MediaReference{{URL: server.URL + "/1"}, {URL: server.URL + "/2"}}, Usage: map[string]any{"generated_images": 2}}
	_, err := finishProtocolAdapterResult(ctx, canvasGenerationInput{Mode: "image", Config: config}, protocol.UnavailableAdapter{}, protocol.GenerationRequest{}, "original", media, videoPollPolicy{})
	var failure *mediaRecoveryError
	if !errors.As(err, &failure) || failure.stage != "billing" || !failure.retryable {
		t.Fatal("expected retryable usage failure", err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	cp, err := s.decodeMediaCheckpoint(stored)
	if err != nil || len(cp.Items) != 2 || cp.Items[0].ResourceID == "" || cp.Items[1].ResourceID == "" {
		t.Fatal("billing outage lost original", err)
	}
	if err := db.Exec("DROP TRIGGER billing_outage").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(t.Context(), stored); err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(t.Context(), stored); err != nil {
		t.Fatal(err)
	}
	saved, err := s.repo.BillingOrder(order.ID)
	if err != nil || saved.ImageUsage == nil || len(saved.ImageUsage.Outputs) != 2 || saved.ImageUsage.Outputs[0].Width != 2 || saved.ImageUsage.Outputs[0].Height != 3 || downloads.Load() != 2 {
		t.Fatal("did not reuse original image dimensions", err, downloads.Load())
	}
}

func TestMediaRecoveryExpiredVideoRefreshesOriginal(t *testing.T) {
	for _, same := range []bool{false, true} {
		t.Run(fmt.Sprintf("same_address_%t", same), func(t *testing.T) { testExpiredVideoOriginal(t, same) })
	}
}

func testExpiredVideoOriginal(t *testing.T, same bool) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	t.Setenv("REDIS_URL", "")
	coordinator, err := platform.NewCoordinator(s.repo.Dialect())
	if err != nil {
		t.Fatal(err)
	}
	s.coordinator = coordinator
	video, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var old, polls, fresh atomic.Int32
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("unexpected generation request")
			http.Error(w, "", 400)
			return
		}
		switch r.URL.Path {
		case "/old":
			old.Add(1)
			w.WriteHeader(403)
		case "/api/v3/contents/generations/tasks/job":
			file := "/fresh"
			if polls.Add(1) == 1 && same {
				file = "/old"
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, "{\"id\":\"job\",\"status\":\"succeeded\",\"content\":{\"video_url\":%q}}", server.URL+file)
		case "/fresh":
			fresh.Add(1)
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(video)
		default:
			t.Error("unexpected path", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL + "/api/v3", InterfaceType: "volcengine-ark-video", Model: "doubao-seedance-test"}
	task := seedMediaTask(t, db, config)
	task.Type = "canvas_video"
	input := canvasGenerationInput{Mode: "video", Config: config}
	raw, _ := json.Marshal(input)
	task.InputJSON = string(raw)
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	adapter, ok := s.protocolRegistry().Resolve(config.InterfaceType)
	if !ok {
		t.Fatal("missing video adapter")
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	result, err := finishProtocolAdapterResult(ctx, input, adapter, protocol.GenerationRequest{}, "job", &protocol.Result{Videos: []protocol.MediaReference{{URL: server.URL + "/old"}}}, videoPollPolicy{})
	attempts := int32(1)
	if same {
		var failure *mediaRecoveryError
		if !errors.As(err, &failure) || !failure.retryable {
			t.Fatal("unchanged URL stopped retrieval", err)
		}
		stored, loadErr := s.repo.Task(task.ID)
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		result, err = s.resumeTaskMedia(t.Context(), stored)
		attempts++
	}
	if err != nil || result["video"] == nil || old.Load() != attempts || fresh.Load() != 1 || polls.Load() != attempts {
		t.Fatal("could not refresh", err, old.Load(), polls.Load(), fresh.Load())
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	cp, err := s.decodeMediaCheckpoint(stored)
	if err != nil || cp.Items[0].Reference.URL != server.URL+"/fresh" || cp.Items[0].SHA256 == "" {
		t.Fatal("missing refreshed checkpoint", err)
	}
}

func TestMediaRecoveryRejectsIncompleteContent(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	picture := mediaTestPNG(t)
	truncated := picture[:len(picture)-12]
	if _, _, err := image.DecodeConfig(bytes.NewReader(truncated)); err != nil {
		t.Fatal("fixture must have readable header")
	}
	for _, kind := range []string{"image", "video"} {
		task := seedMediaTask(t, db, providerConfig{})
		data, mime := truncated, "image/png"
		if kind == "video" {
			data = []byte("\x00\x00\x00\x18ftypisom\x00\x00\x00\x00isommp42")
			mime = "video/mp4"
		}
		ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
		_, _, err := recoverProtocolMedia(ctx, providerConfig{}, kind, []protocol.MediaReference{{DataURL: dataURL(mime, data)}})
		if err == nil {
			t.Fatal("accepted damaged file", kind)
		}
		stored, err := s.repo.Task(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		cp, err := s.decodeMediaCheckpoint(stored)
		if err != nil || cp.Items[0].ResourceID != "" {
			t.Fatal("invalid file was registered", err)
		}
		if _, err := os.Stat(s.mediaTempPath(cp.Items[0].TempName)); err != nil {
			t.Fatal("discarded only copy", err)
		}
	}
}

func TestResourceOffloadRequiresReadableMatchingBytes(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	resource, err := s.repo.Resource(archivedTaskOutputs(*task)[0].ResourceID)
	if err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(s.resourceObjectPath(resource.ObjectKey))
	if err != nil {
		t.Fatal(err)
	}
	var step atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			_, _ = io.Copy(io.Discard, r.Body)
			w.WriteHeader(200)
			return
		}
		if r.Method != http.MethodGet {
			t.Error("unexpected method", r.Method)
			return
		}
		switch step.Load() {
		case 0:
			w.WriteHeader(http.StatusForbidden)
		case 1:
			_, _ = w.Write(make([]byte, len(original)))
		default:
			_, _ = w.Write(original)
		}
	}))
	defer server.Close()
	seedPlatformOSS(t, db, server.URL)
	job := model.ResourceOffloadJob{ID: newID(), ResourceID: resource.ID, TaskID: task.ID, UserID: task.UserID, Size: resource.Size, LocalObjectKey: resource.ObjectKey, TargetProvider: "aliyun", TargetEndpoint: server.URL, TargetBucket: "test-bucket", TargetObjectKey: "remote.png", Status: model.ResourceOffloadStatusPending, NextAttemptAt: time.Now()}
	if err := s.repo.UpsertResourceOffloadJob(&job); err != nil {
		t.Fatal(err)
	}
	for i := range 3 {
		step.Store(int32(i))
		if err := db.Model(&job).Update("next_attempt_at", time.Now().Add(-time.Minute)).Error; err != nil {
			t.Fatal(err)
		}
		claimed, err := s.repo.ClaimNextResourceOffloadJob("worker", time.Minute)
		if err != nil || claimed == nil {
			t.Fatal("missing retry", err)
		}
		s.processResourceOffloadJob(t.Context(), claimed, "worker", map[string]bool{})
		current, err := s.repo.Resource(resource.ID)
		if err != nil {
			t.Fatal(err)
		}
		var row model.ResourceOffloadJob
		if err := db.First(&row, "id=?", job.ID).Error; err != nil {
			t.Fatal(err)
		}
		if i < 2 && (current.Provider != "local" || row.LocalDeleteAfter != nil || row.LastErrorCode != "verify_failed") {
			t.Fatal("switched without verification", row.LastErrorCode)
		}
		if i == 2 && (current.Provider != "aliyun" || row.LocalDeleteAfter == nil) {
			t.Fatal("did not switch after verified readback", row.LastErrorCode)
		}
	}
	step.Store(1)
	if err := db.Model(&job).Update("local_delete_after", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	s.cleanupOffloadedLocalFiles()
	current, err := s.repo.Resource(resource.ID)
	if err != nil || current.Provider != "local" || current.ObjectKey != resource.ObjectKey {
		t.Fatal("corrupt origin did not restore retained copy", err)
	}
	if data, err := os.ReadFile(s.resourceObjectPath(resource.ObjectKey)); err != nil || !bytes.Equal(data, original) {
		t.Fatal("deleted retained original", err)
	}
}

func TestMediaAuditConfirmedOriginalAndHistory(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	if err := s.scanCanvasTaskDeliveries(t.Context(), time.Now()); err != nil {
		t.Fatal(err)
	}
	id := archivedTaskOutputs(*task)[0].ResourceID
	resource, err := s.repo.Resource(id)
	if err != nil {
		t.Fatal(err)
	}
	path := s.resourceObjectPath(resource.ObjectKey)
	if err := os.Rename(path, path+".hold"); err != nil {
		t.Fatal(err)
	}
	if err := s.advanceMediaAudit(t.Context(), &mediaAuditCursor{}); err != nil {
		t.Fatal(err)
	}
	page, err := s.repo.MediaDeliveryMonitor(time.Now(), 10, 0)
	if err != nil || page.Alerts != 1 || page.Items[0].Reason != "original_unreadable" {
		t.Fatal("confirmed missing original not detected", page, err)
	}
	if err := os.Rename(path+".hold", path); err != nil {
		t.Fatal(err)
	}
	if err := s.advanceMediaAudit(t.Context(), &mediaAuditCursor{}); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.Asset{}).Where("user_id=?", task.UserID).Update("status", model.AssetVersionStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 1 || detail.ArchivedOutputs[0].ResourceID != id {
		t.Fatal("lost original download", err)
	}
	missing := seedMediaTask(t, db, providerConfig{})
	missing.ProjectID, missing.Status, missing.Stage = "canvas", model.TaskStatusFailed, "任务结果保存失败"
	if err := db.Save(missing).Error; err != nil {
		t.Fatal(err)
	}
	page, err = s.repo.MediaDeliveryMonitor(time.Now(), 10, 0)
	if err != nil || page.Alerts != 1 || page.Items[0].Reason != "checkpoint_missing" {
		t.Fatal("missing pre-checkpoint alarm or stale alert", page, err)
	}
}

func TestMediaRecoveryBillingBatchKeepsHealthySiblings(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	picture := mediaTestPNG(t)
	var hits [3]atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var index int
		if _, err := fmt.Sscanf(r.URL.Path, "/image/%d", &index); err != nil || index < 0 || index >= len(hits) {
			http.NotFound(w, r)
			return
		}
		if hits[index].Add(1) == 1 && index == 1 {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(picture)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	task.ProjectID = "canvas"
	task.SubmissionHash = "accepted"
	input := canvasGenerationInput{Mode: "image", Config: config, Metadata: map[string]any{"nodeId": "original", "serverDelivery": true}}
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	task.InputJSON = string(raw)
	order := model.BillingOrder{ID: newID(), TaskID: task.ID, UserID: task.UserID, Status: model.BillingStatusRunning, IdempotencyKey: newID(), BillingMode: "image_usage", ImagePricing: &model.ImagePricing{OutputTiers: []model.ImagePriceTier{{MaxPixels: 100, UnitPriceMicrocredits: 100}}}}
	if err := db.Create(&order).Error; err != nil {
		t.Fatal(err)
	}
	task.BillingOrderID = order.ID
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	result := &protocol.Result{}
	for i := range hits {
		result.Images = append(result.Images, protocol.MediaReference{URL: fmt.Sprintf("/image/%d", i)})
	}
	_, err = finishProtocolAdapterResult(ctx, input, protocol.UnavailableAdapter{}, protocol.GenerationRequest{}, "job", result, videoPollPolicy{})
	var failure *mediaRecoveryError
	if !errors.As(err, &failure) || failure.stage != "download" || !failure.retryable {
		t.Fatal("expected retryable second file", err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	cp, err := s.decodeMediaCheckpoint(stored)
	if err != nil || len(cp.Items) != 3 || cp.Items[0].ResourceID == "" || cp.Items[1].ResourceID != "" || cp.Items[2].ResourceID == "" {
		t.Fatal("healthy files were not protected", err)
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 2 || detail.ArchivedOutputs[1].OutputIndex != 2 || detail.MediaOutputCount != 3 {
		t.Fatal("healthy originals not available during recovery", err)
	}
	page, err := s.TaskHistory(task.UserID, TaskListOptions{ProjectID: "canvas", MediaResultsOnly: true, Limit: 10}, "")
	if err != nil || len(page.Tasks) != 1 || len(page.Tasks[0].ArchivedOutputs) != 2 || page.Tasks[0].ArchivedOutputs[1].OutputIndex != 2 {
		t.Fatal("missing paid siblings in history", err)
	}
	if err := db.Model(&order).Update("status", model.BillingStatusRefunded).Error; err != nil {
		t.Fatal(err)
	}
	detail, err = s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 0 {
		t.Fatal("refunded outputs exposed", err)
	}
	if err := db.Model(&order).Update("status", model.BillingStatusRunning).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(t.Context(), stored); err != nil {
		t.Fatal(err)
	}
	if hits[0].Load() != 1 || hits[1].Load() != 2 || hits[2].Load() != 1 {
		t.Fatal("downloaded healthy originals again")
	}
	saved, err := s.repo.BillingOrder(order.ID)
	if err != nil || saved.ImageUsage == nil || len(saved.ImageUsage.Outputs) != 3 {
		t.Fatal("missing final usage", err)
	}
}
