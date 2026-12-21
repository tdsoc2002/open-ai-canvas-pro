package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

func newMediaRecoveryTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	db := newSQLiteTestDB(t)
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	return &Service{repo: repository.New(db), dataDir: t.TempDir(), activeCancels: make(map[string]context.CancelFunc)}, db
}

func mediaTestPNG(t *testing.T) []byte {
	t.Helper()
	var buffer bytes.Buffer
	if err := png.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, 2, 3))); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func seedMediaTask(t *testing.T, db *gorm.DB, config providerConfig) *model.Task {
	t.Helper()
	input, err := json.Marshal(canvasGenerationInput{Mode: "image", Config: config, Prompt: "test"})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	task := &model.Task{ID: newID(), UserID: "media-user", Type: "canvas_image", Status: model.TaskStatusRunning, InputJSON: string(input), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1, CreatedAt: time.Now()}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	return task
}

func TestMediaRecoveryDownloadFailureResumesSameTaskAfterRestart(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	s, db := newMediaRecoveryTestService(t)
	picture := mediaTestPNG(t)
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("recovery submitted generation: %s", r.Method)
		}
		if downloads.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(picture)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	task.Prompt = "雨夜车站，主角回头"
	if err := db.Model(task).Update("prompt", task.Prompt).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(context.Background(), s, *task), mediaExecutionTaskKey{}, *task)
	_, handled, failure := recoverProtocolMedia(ctx, config, "image", []protocol.MediaReference{{URL: server.URL + "/result?token=private-test-token"}})
	if !handled || failure == nil {
		t.Fatalf("handled=%v failure=%v", handled, failure)
	}
	if err := s.handleMediaRecoveryFailure(task, failure); err != nil {
		t.Fatal(err)
	}
	saved, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if saved.Status != model.TaskStatusRunning || saved.NextPollAt == nil || saved.LeaseOwner != "" {
		t.Fatalf("not deferred: %+v", saved)
	}
	if saved.MediaRecoveryJSON == "" || strings.Contains(saved.MediaRecoveryJSON, "private-test-token") {
		t.Fatal("missing/encrypted checkpoint")
	}
	public, _ := json.Marshal(taskForOutput(*saved))
	if bytes.Contains(public, []byte("mediaRecovery")) || bytes.Contains(public, []byte("private-test-token")) {
		t.Fatal("checkpoint leaked")
	}
	if err := db.Model(&model.Task{}).Where("id = ?", task.ID).Update("next_poll_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	// A fresh service has no in-memory state or downloaded bytes from generation.
	restarted := &Service{repo: s.repo, dataDir: s.dataDir, activeCancels: make(map[string]context.CancelFunc)}
	claimed, err := restarted.repo.ClaimNextTask("worker-b", time.Minute)
	if err != nil || claimed == nil {
		t.Fatalf("claim: %v", err)
	}
	if err := restarted.taskWorker().processClaimedTask(claimed, nil); err != nil {
		t.Fatal(err)
	}
	completed, _ := s.repo.Task(task.ID)
	if completed.Status != model.TaskStatusSucceeded || completed.MediaStage != "completed" {
		t.Fatalf("not delivered: %s %s", completed.Status, completed.MediaStage)
	}
	if downloads.Load() != 2 {
		t.Fatalf("downloads=%d", downloads.Load())
	}
	var assets []model.Asset
	if err := db.Find(&assets, "user_id = ?", task.UserID).Error; err != nil {
		t.Fatal(err)
	}
	if len(assets) != 1 || !strings.HasPrefix(assets[0].ID, "generation_") {
		t.Fatalf("assets: %+v", assets)
	}
	if assets[0].Title != "图片1" || !strings.Contains(assets[0].PayloadJSON, assets[0].Title) {
		t.Fatalf("recovery lost asset name: %+v", assets[0])
	}
	if err := db.Model(&assets[0]).Update("title", "用户改名").Error; err != nil {
		t.Fatal(err)
	}
	if err := restarted.registerRecoveredMediaAssets(*completed); err != nil {
		t.Fatal(err)
	}
	var renamed model.Asset
	if err := db.First(&renamed, "id = ?", assets[0].ID).Error; err != nil || renamed.Title != "用户改名" {
		t.Fatalf("replay overwrote name: %+v err=%v", renamed, err)
	}
	var count int64
	db.Model(&model.Asset{}).Where("user_id = ?", task.UserID).Count(&count)
	if count != 1 {
		t.Fatalf("duplicate assets: %d", count)
	}
	db.Model(&model.BillingOrder{}).Count(&count)
	if count != 0 {
		t.Fatal("recovery created a billing order")
	}
	files, err := os.ReadDir(filepath.Join(s.dataDir, "media-staging"))
	if err != nil || len(files) != 0 {
		t.Fatalf("staging not cleaned: %v %v", files, err)
	}
}

func TestMediaRecoveryUploadFailureReusesStagedFileAndResource(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	s, db := newMediaRecoveryTestService(t)
	seedPlatformOSS(t, db, "http://127.0.0.1:1")
	// Platform OSS failure normally falls back to local storage. Block that write to exercise recovery.
	localResourceDir := filepath.Join(s.dataDir, "resources")
	if err := os.WriteFile(localResourceDir, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	task := seedMediaTask(t, db, providerConfig{})
	temp, err := s.stageInlineMedia(mediaTestPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: temp, MIMEType: "image/png"}}}
	if err := s.saveMediaCheckpoint(task, checkpoint, "upload"); err != nil {
		t.Fatal(err)
	}
	_, failure := s.materializeTaskMedia(context.Background(), task, providerConfig{}, checkpoint)
	var delivery *mediaRecoveryError
	if !errors.As(failure, &delivery) || delivery.stage != "upload" {
		t.Fatalf("expected OSS failure, got %v", failure)
	}
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if err != nil || resource == nil || resource.Status == model.ResourceStatusReady || resource.Provider == "local" {
		t.Fatalf("silently degraded upload: %+v %v", resource, err)
	}
	if _, err := os.Stat(s.mediaTempPath(temp)); err != nil {
		t.Fatal("upload failure discarded download", err)
	}
	if err := os.Remove(localResourceDir); err != nil {
		t.Fatal(err)
	}
	// Simulate fixing storage configuration on the same existing object identity.
	resource.Provider, resource.ObjectKey = "local", "recovered/picture.png"
	if err := s.repo.SaveResource(resource); err != nil {
		t.Fatal(err)
	}
	output, err := s.resumeTaskMedia(context.Background(), task)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.finishTaskMediaRecovery(task, output, nil); err != nil {
		t.Fatal(err)
	}
	ready, _ := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if ready.ID != resource.ID || ready.Status != model.ResourceStatusReady {
		t.Fatal("resource identity changed")
	}
	var count int64
	db.Model(&model.Resource{}).Where("user_id = ?", task.UserID).Count(&count)
	if count != 1 {
		t.Fatalf("duplicate resource count=%d", count)
	}
}

func TestProtocolVideoArchiveRetriesConfiguredStorageWithoutLocalFallback(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("video archive verification requires ffmpeg")
	}
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	video, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var available atomic.Bool
	var videoWrites atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !available.Load() {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		switch r.Method {
		case http.MethodPut:
			body, err := io.ReadAll(r.Body)
			if err != nil {
				t.Error(err)
				return
			}
			// 原件完成后可独立上传 JPEG 封面，分别校验两种对象。
			if http.DetectContentType(body) == "image/jpeg" {
				if _, format, err := image.Decode(bytes.NewReader(body)); err != nil || format != "jpeg" {
					t.Errorf("invalid poster: %v", err)
				}
				w.Header().Set("ETag", `"poster"`)
				return
			}
			if !bytes.Equal(body, video) {
				t.Errorf("stored object differs from original video: %d bytes", len(body))
			}
			videoWrites.Add(1)
			w.Header().Set("ETag", `"original-video"`)
		case http.MethodGet:
			if r.Header.Get("Range") == "" {
				_, _ = w.Write(video)
				return
			}
			if r.Header.Get("Range") != "bytes=0-0" {
				t.Errorf("unexpected verification range: %q", r.Header.Get("Range"))
			}
			w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-0/%d", len(video)))
			w.Header().Set("Content-Length", "1")
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(video[:1])
		default:
			t.Errorf("unexpected storage method: %s", r.Method)
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer server.Close()
	seedPlatformOSS(t, db, server.URL)
	task := seedMediaTask(t, db, providerConfig{})
	staged, err := s.stageInlineMedia(video)
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{
		Mode: "video", Items: []mediaCheckpointItem{{TempName: staged}},
		VideoResultTaskID: "job-storage-retry", StartedAt: time.Now(),
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
		t.Fatal(err)
	}
	_, err = s.resumeTaskMedia(context.Background(), task)
	var delivery *mediaRecoveryError
	if !errors.As(err, &delivery) || delivery.stage != "upload" || !delivery.retryable {
		t.Fatalf("expected retriable archive upload failure: %v", err)
	}
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if err != nil || resource == nil || resource.Status != model.ResourceStatusFailed || resource.Provider == "local" {
		t.Fatalf("failed archive changed the storage target: %+v, %v", resource, err)
	}
	var jobs int64
	if err := db.Model(&model.ResourceOffloadJob{}).Where("task_id = ?", task.ID).Count(&jobs).Error; err != nil || jobs != 0 {
		t.Fatalf("archive produced a local offload job: %d, %v", jobs, err)
	}
	if _, err := os.Stat(s.mediaTempPath(staged)); err != nil {
		t.Fatalf("failed archive discarded the video: %v", err)
	}
	available.Store(true)
	if _, err := s.resumeTaskMedia(context.Background(), task); err != nil {
		t.Fatal(err)
	}
	ready, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if err != nil || ready == nil || ready.ID != resource.ID || ready.Status != model.ResourceStatusReady || ready.Provider != resource.Provider {
		t.Fatalf("archive retry did not complete the original resource: %+v, %v", ready, err)
	}
	if videoWrites.Load() != 1 {
		t.Fatalf("expected exactly one video upload, got %d", videoWrites.Load())
	}
	if _, err := os.Stat(s.mediaTempPath(staged)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("verified archive did not clear staging: %v", err)
	}
}

func TestMediaRecoveryRegistrationRollbackAndRetryWithoutDownload(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	temp, err := s.stageInlineMedia(mediaTestPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: temp, MIMEType: "image/png"}}}
	if err := s.saveMediaCheckpoint(task, checkpoint, "local_save"); err != nil {
		t.Fatal(err)
	}
	output, err := s.materializeTaskMedia(context.Background(), task, providerConfig{}, checkpoint)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.mediaTempPath(temp)); !os.IsNotExist(err) {
		t.Fatalf("staging copy was not released after resource persistence: %v", err)
	}
	encoded, _ := json.Marshal(output)
	if err := db.Exec(`CREATE TRIGGER reject_media_asset BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT, 'injected asset failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, encoded, nil, false); err == nil {
		t.Fatal("registration failure was ignored")
	}
	saved, _ := s.repo.Task(task.ID)
	if saved.Status != model.TaskStatusRunning || saved.ResultJSON != "" {
		t.Fatal("false succeeded task escaped transaction")
	}
	if err := db.Exec(`DROP TRIGGER reject_media_asset`).Error; err != nil {
		t.Fatal(err)
	}
	output, err = s.resumeTaskMedia(context.Background(), saved)
	if err != nil {
		t.Fatal("ready resource must not need staged file or URL", err)
	}
	if err := s.finishTaskMediaRecovery(saved, output, nil); err != nil {
		t.Fatal(err)
	}
}

func TestMediaRecoveryFencesLeasesCancellationAndManualRetries(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{Reference: protocol.MediaReference{URL: "https://example.test/result"}}}}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
		t.Fatal(err)
	}
	stale := *task
	stale.LeaseOwner = "obsolete-worker"
	if err := s.saveMediaCheckpoint(&stale, checkpoint, "upload"); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatalf("stale write: %v", err)
	}
	if err := db.Model(task).Updates(map[string]any{"status": model.TaskStatusFailed, "lease_owner": "", "lease_expires_at": nil}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecoverTaskMedia("other-user", task.ID); err == nil {
		t.Fatal("cross-user recovery")
	}
	queued, err := s.RecoverTaskMedia(task.UserID, task.ID)
	if err != nil || queued.ID != task.ID {
		t.Fatalf("manual recovery: %v", err)
	}
	duplicate, err := s.RecoverTaskMedia(task.UserID, task.ID)
	if err != nil || duplicate.ID != task.ID {
		t.Fatalf("duplicate click: %v", err)
	}
	if err := db.Model(task).Update("status", model.TaskStatusCancelled).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.RecoverTaskMedia(task.UserID, task.ID); err == nil {
		t.Fatal("cancelled task revived")
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "register"); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatalf("cancelled write: %v", err)
	}
}

func TestMediaRecoveryDoesNotFailOverGenerationRoute(t *testing.T) {
	p := &taskRouteExecutionPortStub{nextAttempts: map[string]*model.RouteAttempt{"first": {RouteID: "second"}}, processResults: map[string]taskRouteExecutionStubResult{"first": {err: &mediaRecoveryError{stage: "download", retryable: true, cause: errors.New("connection reset")}}}}
	result, err := (&taskRouteExecutor{port: p}).execute(context.Background(), &model.Task{RouteID: "first"}, &model.RouteAttempt{RouteID: "first"})
	if err != nil || !result.providerSucceeded || len(p.processCalls) != 1 || p.finished[0] != "first:succeeded" {
		t.Fatalf("delivery entered model failover: %+v %v", result, err)
	}
}

func TestMediaSaveQueueDoesNotSpendRetryBudget(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	waiting := time.Now().Add(-30 * time.Minute)
	checkpoint := &mediaCheckpoint{
		Mode: "image", StartedAt: waiting.Add(-time.Minute), WaitingSince: waiting, Attempts: 1,
		Items: []mediaCheckpointItem{{Reference: protocol.MediaReference{URL: "https://example.test/picture"}}},
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
		t.Fatal(err)
	}
	if err := s.finishTaskMediaRecovery(task, nil, &mediaRecoveryError{stage: "download", cause: errMediaRecoveryBusy}); err != nil {
		t.Fatal(err)
	}
	saved, err := s.repo.Task(task.ID)
	if err != nil || saved.Status != model.TaskStatusRunning || saved.LeaseOwner != "" || saved.NextPollAt == nil {
		t.Fatalf("waiting task did not yield its worker: %+v, %v", saved, err)
	}
	if err := db.Model(saved).Update("next_poll_at", nil).Error; err != nil {
		t.Fatal(err)
	}
	claimed, err := s.repo.ClaimNextTask("media-worker", time.Minute)
	if err != nil || claimed == nil {
		t.Fatalf("claim after waiting: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = s.resumeTaskMedia(ctx, claimed)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected interrupted save, got %v", err)
	}
	if err := s.finishTaskMediaRecovery(claimed, nil, err); err != nil {
		t.Fatal(err)
	}
	after, err := s.decodeMediaCheckpoint(claimed)
	if err != nil || after.Attempts != 2 || !after.WaitingSince.IsZero() || time.Since(after.StartedAt) > 2*time.Minute {
		t.Fatalf("waiting consumed recovery budget: %+v, %v", after, err)
	}
}

func TestMediaRecoveryTerminalStagesLimitsAndPublicList(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	for _, tc := range []struct {
		name     string
		attempts int
		age      time.Duration
		failure  *mediaRecoveryError
	}{
		{"permanent", 0, 0, &mediaRecoveryError{stage: "upload", cause: providerHTTPError{StatusCode: 403}}},
		{"budget", 4, 0, &mediaRecoveryError{stage: "download", retryable: true, cause: errors.New("reset")}},
		{"expired", 0, time.Hour, &mediaRecoveryError{stage: "register", retryable: true, cause: errors.New("database unavailable")}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			task := seedMediaTask(t, db, providerConfig{})
			checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now().Add(-tc.age), Attempts: tc.attempts, Items: []mediaCheckpointItem{{Reference: protocol.MediaReference{URL: "https://example.test/private"}}}}
			if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
				t.Fatal(err)
			}
			if err := s.handleMediaRecoveryFailure(task, tc.failure); err == nil {
				t.Fatal("terminal failure swallowed")
			}
			saved, err := s.repo.Task(task.ID)
			if err != nil || saved.Status != model.TaskStatusFailed || saved.MediaStage != tc.failure.stage {
				t.Fatalf("terminal stage: %+v %v", saved, err)
			}
			if !strings.Contains(saved.Error, "作品已生成") {
				t.Fatalf("wrong user message: %s", saved.Error)
			}
			listed, err := s.repo.Tasks(task.UserID, 100, "", false)
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, item := range taskSummariesForOutput(listed) {
				if item.ID == task.ID {
					found = item.CanRecoverMedia && item.MediaStage == tc.failure.stage
				}
			}
			if !found {
				t.Fatal("list lost recovery capability")
			}
		})
	}
}

func TestMediaRecoveryManualGuardsDoNotChangeBilling(t *testing.T) {
	for _, name := range []string{"refunded", "wrong-owner", "limit", "cooldown", "deleted-project"} {
		t.Run(name, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			task := seedMediaTask(t, db, providerConfig{})
			checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{Reference: protocol.MediaReference{URL: "https://example.test/result"}}}}
			order := model.BillingOrder{ID: newID(), TaskID: task.ID, UserID: task.UserID, IdempotencyKey: newID(), Status: model.BillingStatusUncertain, ReservedAmountMicrocredits: 100}
			switch name {
			case "refunded":
				order.Status = model.BillingStatusRefunded
			case "wrong-owner":
				order.UserID = "another-user"
			case "limit":
				checkpoint.ManualAttempts = 3
			case "cooldown":
				checkpoint.LastManualAt = time.Now()
			case "deleted-project":
				task.ProjectID = "deleted-project"
			}
			if err := db.Create(&order).Error; err != nil {
				t.Fatal(err)
			}
			if err := s.saveMediaCheckpoint(task, checkpoint, "upload"); err != nil {
				t.Fatal(err)
			}
			if err := db.Model(task).Updates(map[string]any{"status": model.TaskStatusFailed, "lease_owner": "", "lease_expires_at": nil, "billing_order_id": order.ID, "project_id": task.ProjectID}).Error; err != nil {
				t.Fatal(err)
			}
			if _, err := s.RecoverTaskMedia(task.UserID, task.ID); err == nil {
				t.Fatal("guard bypassed")
			}
			saved, _ := s.repo.Task(task.ID)
			if saved.Status != model.TaskStatusFailed {
				t.Fatal("guard changed task")
			}
			unchanged, err := s.repo.BillingOrder(order.ID)
			if err != nil || unchanged.Status != order.Status || unchanged.ReservedAmountMicrocredits != 100 {
				t.Fatalf("billing changed: %+v %v", unchanged, err)
			}
		})
	}
}

func TestMediaRecoveryVideoDownloadDoesNotRewriteGenerationLog(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	for _, item := range []model.ApiCallLog{
		{ID: "media-create", UserID: task.UserID, TaskID: task.ID, Capability: "video", RequestKind: "create", Method: "POST", Billable: true, Status: model.ApiCallStatusSucceeded, StatusCode: 200},
		{ID: "media-download", UserID: task.UserID, TaskID: task.ID, Capability: "video", RequestKind: "download", Method: "GET", Status: model.ApiCallStatusFailed, StatusCode: 503},
	} {
		if err := s.LogAPICall(item); err != nil {
			t.Fatal(err)
		}
	}
	var logs []model.ApiCallLog
	if err := db.Where("task_id = ?", task.ID).Order("id").Find(&logs).Error; err != nil {
		t.Fatal(err)
	}
	if len(logs) != 2 || logs[0].Status != model.ApiCallStatusSucceeded || logs[1].Status != model.ApiCallStatusFailed || logs[1].Billable {
		t.Fatalf("merged delivery into generation: %+v", logs)
	}
}

func TestProtocolVideoContentStreamsIntoTaskArchive(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil || !mediaProbeAvailable() {
		t.Skip("video archive verification requires ffmpeg and ffprobe")
	}
	for _, provider := range []string{"tack2ai-video", tack2aiSeedanceTDProtocol} {
		t.Run(provider, func(t *testing.T) {
			testProtocolVideoArchiveResume(t, provider)
		})
	}
}

func testProtocolVideoArchiveResume(t *testing.T, provider string) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	s, db := newMediaRecoveryTestService(t)
	coordinator, err := platform.NewCoordinator(s.repo.Dialect())
	if err != nil {
		t.Fatal(err)
	}
	s.coordinator = coordinator
	var adapter protocol.Adapter
	if provider == tack2aiSeedanceTDProtocol {
		adapter = loadOfficialProtocolAdapterForTest(t, provider+".yingce-plugin")
	} else {
		var ok bool
		adapter, ok = tack2aiTestRuntime(t).registrySnapshot().Resolve(provider)
		if !ok {
			t.Fatal("missing Tack2AI video adapter")
		}
	}
	const resultSize = maxProviderResponseBytes + 1
	fixture, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var freeBox [8]byte
	binary.BigEndian.PutUint32(freeBox[:4], uint32(resultSize-int64(len(fixture))))
	copy(freeBox[4:], "free")
	prefix := append(fixture, freeBox[:]...)
	resumeOffset := int64(len(prefix))
	chunk := make([]byte, 1<<20)
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/v1/videos/job-1/content" || r.Header.Get("Authorization") != "Bearer test-only-key" {
			t.Errorf("unexpected result request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("ETag", `"job-1-mp4"`)
		if downloads.Add(1) == 1 {
			w.Header().Set("Content-Length", strconv.FormatInt(resultSize, 10))
			_, _ = w.Write(prefix)
			return
		}
		if r.Header.Get("Range") != "bytes="+strconv.FormatInt(resumeOffset, 10)+"-" || r.Header.Get("If-Range") != `"job-1-mp4"` {
			t.Error("second request did not resume the same video")
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Length", strconv.FormatInt(resultSize-resumeOffset, 10))
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", resumeOffset, resultSize-1, resultSize))
		w.WriteHeader(http.StatusPartialContent)
		for remaining := resultSize - resumeOffset; remaining > 0; remaining -= int64(len(chunk)) {
			if _, err := w.Write(chunk[:min(remaining, int64(len(chunk)))]); err != nil {
				return
			}
		}
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL + "/v1", APIKey: "test-only-key", InterfaceType: provider}
	input := canvasGenerationInput{Mode: "video", Config: config}
	task := seedMediaTask(t, db, config)
	task.Type = "canvas_video"
	if err := db.Model(task).Update("type", task.Type).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(context.Background(), s, *task), mediaExecutionTaskKey{}, *task)
	result, err := finishProtocolAdapterResult(ctx, input, adapter, protocol.GenerationRequest{}, "job-1", nil, fastVideoPollPolicy())
	if !errors.Is(err, errProtocolVideoArchiveQueued) || downloads.Load() != 0 {
		t.Fatalf("result endpoint contacted before queueing: %+v, error=%v, requests=%d", result, err, downloads.Load())
	}
	if err := s.finishTaskMediaRecovery(task, nil, err); err != nil {
		t.Fatal(err)
	}
	saved, err := s.repo.ClaimNextVideoArchive("archive-worker", time.Minute)
	if err != nil || saved == nil || saved.ProviderRequestID != "job-1" {
		t.Fatalf("load archived task: %v", err)
	}
	checkpoint, err := s.decodeMediaCheckpoint(saved)
	if err != nil || checkpoint.VideoResultRequest == nil {
		t.Fatalf("missing result endpoint in archive checkpoint: %v", err)
	}
	if checkpoint.StandardVideo {
		t.Fatal("expected a resumable Tack2AI video archive on the local gateway")
	}
	if _, err := s.resumeTaskMedia(ctx, saved); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("interrupted download returned %v", err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_video_archive BEFORE UPDATE ON tasks WHEN NEW.media_stage = 'local_save' BEGIN SELECT RAISE(ABORT, 'injected checkpoint failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(ctx, saved); err == nil {
		t.Fatal("injected checkpoint failure was ignored")
	}
	if diskCopy, err := os.Stat(s.mediaTempPath(checkpoint.Items[0].TempName)); err != nil || diskCopy.Size() != resultSize {
		t.Fatalf("complete video was not retained: %v", err)
	}
	if err := db.Exec(`DROP TRIGGER reject_video_archive`).Error; err != nil {
		t.Fatal(err)
	}
	result, err = s.resumeTaskMedia(ctx, saved)
	if err != nil || downloads.Load() != 2 {
		t.Fatalf("archive did not reuse the completed download: error=%v, requests=%d", err, downloads.Load())
	}
	video, _ := result["video"].(map[string]interface{})
	id, _ := video["resourceId"].(string)
	if id == "" || !strings.HasPrefix(stringValue(video["dataUrl"]), "/api/") {
		t.Fatalf("video was not returned as a stored resource: resource ID %q", id)
	}
	resource, body, err := s.OpenResource(task.UserID, id)
	if err != nil {
		t.Fatal(err)
	}
	defer body.Close()
	if n, err := io.Copy(io.Discard, body); err != nil || n != resultSize || resource.Size != resultSize {
		t.Fatalf("archived sizes: body=%d resource=%d want=%d, error=%v", n, resource.Size, resultSize, err)
	}
}

func TestPeriodicStagingCleanupRetainsQueuedVideo(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	name := protocolVideoArchiveName(task.ID, "original")
	checkpoint := &mediaCheckpoint{
		Mode: "video", StartedAt: time.Now(), VideoResultTaskID: "original",
		Items: []mediaCheckpointItem{{TempName: name}},
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.prepareMediaStaging(); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-8 * 24 * time.Hour)
	for _, file := range []string{name, name + ".part", name + ".resume", "result-unused"} {
		path := s.mediaTempPath(file)
		if err := os.WriteFile(path, []byte("staging"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, old, old); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.prepareMediaStaging(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.mediaTempPath("result-unused")); err != nil {
		t.Fatalf("allocation should not run cleanup: %v", err)
	}
	if err := s.cleanupMediaStaging(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.mediaTempPath("result-unused")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("orphan not removed: %v", err)
	}
	for _, file := range []string{name, name + ".part", name + ".resume"} {
		if _, err := os.Stat(s.mediaTempPath(file)); err != nil {
			t.Fatalf("queued video lost %s: %v", file, err)
		}
	}
}

func TestMediaRecoveryExpiredLeaseAndStagingFiles(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{}}}
	if err := db.Model(task).Update("lease_expires_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatalf("expired lease wrote: %v", err)
	}
	for _, name := range []string{"../result-secret", "other", "", "result-dir/file"} {
		if s.mediaTempPath(name) != "" {
			t.Fatalf("unsafe staging name %s", name)
		}
	}
	file, err := s.newMediaTemp(0)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := s.newMediaTemp(0); err != nil {
		t.Fatalf("second staging file rejected: %v", err)
	}
}

func TestTack2AIAudioRecoveryRedownloadsUndecodableFile(t *testing.T) {
	requireFFmpegTools(t)
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	path := filepath.Join(t.TempDir(), "clip.wav")
	if err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=duration=0.1", path).Run(); err != nil {
		t.Fatal(err)
	}
	audio, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/clip.wav" {
			t.Errorf("unexpected recovery request: %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Type", "audio/wav")
		if downloads.Add(1) == 1 {
			_, _ = w.Write(make([]byte, len(audio)))
			return
		}
		_, _ = w.Write(audio)
	}))
	defer server.Close()
	config := providerConfig{InterfaceType: tack2aiAudioTaskProtocol, BaseURL: server.URL}
	input, err := json.Marshal(canvasGenerationInput{Mode: "audio", Config: config, Prompt: "test"})
	if err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	task := model.Task{ID: newID(), UserID: "media-user", Type: "canvas_audio", Status: model.TaskStatusRunning, InputJSON: string(input), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1, CreatedAt: time.Now()}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, task), mediaExecutionTaskKey{}, task)
	_, handled, failure := recoverProtocolMedia(ctx, config, "audio", []protocol.MediaReference{{URL: server.URL + "/clip.wav"}})
	var stage *mediaRecoveryError
	if !handled || !errors.As(failure, &stage) {
		t.Fatalf("未拦截损坏音频: %v", failure)
	}
	saved, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	result, err := s.resumeTaskMedia(t.Context(), saved)
	if err != nil || result["audio"] == nil || downloads.Load() != 2 || stage.stage != "download" || !stage.retryable {
		t.Fatalf("恢复损坏的音频失败: downloads=%d stage=%s retryable=%v err=%v", downloads.Load(), stage.stage, stage.retryable, err)
	}
}

func TestTack2AIAudioRecoveryStopsOnBrokenInlineSource(t *testing.T) {
	requireFFmpegTools(t)
	s, db := newMediaRecoveryTestService(t)
	expires := time.Now().Add(time.Hour)
	task := model.Task{ID: newID(), UserID: "media-user", Type: "canvas_audio", Status: model.TaskStatusRunning, LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1, CreatedAt: time.Now()}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, task), mediaExecutionTaskKey{}, task)
	config := providerConfig{InterfaceType: tack2aiAudioTaskProtocol}
	_, handled, err := recoverProtocolMedia(ctx, config, "audio", []protocol.MediaReference{{DataURL: dataURL("audio/mpeg", make([]byte, 8192))}})
	var failure *mediaRecoveryError
	if !handled || !errors.As(err, &failure) || failure.stage != "download" || failure.retryable {
		t.Fatalf("没有可恢复链接的损坏内联音频不应重取: %v", err)
	}
}

func TestMediaRecoveryAudioKeepsAllReturnedResults(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	s, db := newMediaRecoveryTestService(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write([]byte("audio-result"))
	}))
	defer server.Close()
	expires := time.Now().Add(time.Hour)
	input, err := json.Marshal(canvasGenerationInput{Mode: "audio", Config: providerConfig{BaseURL: server.URL}, Prompt: "test"})
	if err != nil {
		t.Fatal(err)
	}
	task := &model.Task{ID: newID(), UserID: "media-user", Type: "canvas_audio", Status: model.TaskStatusRunning, InputJSON: string(input), LeaseOwner: "worker-a", LeaseExpiresAt: &expires, RouteRun: 1, CreatedAt: time.Now()}
	if err := db.Create(task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(context.Background(), s, *task), mediaExecutionTaskKey{}, *task)
	result, handled, recoveryErr := recoverProtocolMedia(ctx, providerConfig{BaseURL: server.URL}, "audio", []protocol.MediaReference{
		{URL: server.URL + "/voice.wav", MIMEType: "audio/mpeg"},
		{URL: server.URL + "/emotion.wav", MIMEType: "audio/mpeg"},
	})
	if !handled || recoveryErr != nil {
		t.Fatalf("handled=%v err=%v", handled, recoveryErr)
	}
	audios, ok := result["audios"].([]interface{})
	if !ok || len(audios) != 2 {
		t.Fatalf("audios=%#v result=%#v", result["audios"], result)
	}
	if _, ok := result["audio"]; !ok {
		t.Fatal("legacy singular audio result missing")
	}
}
