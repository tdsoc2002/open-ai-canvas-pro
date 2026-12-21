package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

func TestMediaRecoveryWorkerReclaimsAfterFirstCheckpointOutage(t *testing.T) {
	s, db := newTeamGenerationTestService(t)
	image := base64.StdEncoding.EncodeToString(mediaTestPNG(t))
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, image)
	}))
	defer upstream.Close()
	key, err := s.encryptSettingSecret(newID())
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{"base_url": upstream.URL, "api_key": key}).Error; err != nil {
		t.Fatal(err)
	}
	nodes := strings.ReplaceAll(waitingCanvasNode, `"taskId":"$task"`, `"taskClientOperationId":"op","serverDelivery":true`)
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceOpenAIImage), "gpt-image-1")
	for _, row := range []any{
		&model.CanvasProject{ID: "canvas", UserID: "user", Title: "board", Revision: 1, PayloadJSON: `{"id":"canvas","nodes":` + nodes + `,"title":"board","connections":[],"chatSessions":[]}`},
		&model.ChannelModel{ID: "image-model", ChannelID: "channel", ModelKey: "gpt-image-1", Capability: "image", Protocol: model.ChannelInterfaceOpenAIImage, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: "fixed_request", PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "image-price", ChannelModelID: "image-model", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100_000, PriceConfigured: true, Enabled: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	accepted, err := s.CreateTask("user", CreateTaskRequest{ProjectID: "canvas", Type: "canvas_image", Operation: "image", Prompt: "test", Input: map[string]any{
		"mode": "image", "metadata": map[string]any{"nodeId": "original", "serverDelivery": true, "clientOperationId": "op"},
		"config": map[string]any{"channelId": "channel", "model": "gpt-image-1", "size": "1024x1024", "count": "1"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_checkpoint BEFORE UPDATE OF media_recovery_json ON tasks WHEN NEW.media_stage = 'download' BEGIN SELECT RAISE(ABORT, 'injected checkpoint failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.taskWorker().processNextTask(); err == nil {
		t.Fatal("expected a failed checkpoint until the database recovers")
	}
	pending, err := s.repo.Task(accepted.ID)
	if err != nil || pending.Status != model.TaskStatusRunning || pending.MediaRecoveryJSON != "" || calls.Load() != 1 {
		t.Fatalf("request did not stay in-flight: calls=%d err=%v", calls.Load(), err)
	}
	if _, err := os.Stat(filepath.Join(s.dataDir, "media-staging", pendingMediaName(pending))); err != nil {
		t.Fatalf("worker discarded the generated image: %v", err)
	}
	if err := db.Exec("DROP TRIGGER reject_checkpoint").Error; err != nil {
		t.Fatal(err)
	}
	// 仅推进原租约的到期时间；重领、恢复、结算、交付均经过实际 worker。
	if err := db.Model(pending).UpdateColumn("lease_expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.taskWorker().processNextTask(); err != nil {
		t.Fatal(err)
	}
	done, err := s.repo.Task(accepted.ID)
	if err != nil || done.Status != model.TaskStatusSucceeded || done.Attempts != 2 || calls.Load() != 1 {
		t.Fatalf("worker reissued or failed to recover: calls=%d err=%v", calls.Load(), err)
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), *done.CompletedAt); err != nil {
		t.Fatal(err)
	}
	detail, err := s.Task("user", done.ID)
	if err != nil || detail.CanvasDelivery == nil || detail.CanvasDelivery.State != model.CanvasDeliveryConfirmed || len(detail.ArchivedOutputs) != 1 {
		t.Fatalf("missing output after recovery: %v", err)
	}
	var orders []model.BillingOrder
	if err := db.Where("task_id = ?", done.ID).Find(&orders).Error; err != nil || len(orders) != 1 || orders[0].Status != model.BillingStatusSettled {
		t.Fatalf("billing count=%d err=%v", len(orders), err)
	}
}

func TestMediaRecoveryPartialBatchProtectsEveryStoredOutput(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	image := protocol.MediaReference{DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t))}
	_, handled, err := recoverProtocolMedia(ctx, providerConfig{}, "image", []protocol.MediaReference{
		image, {DataURL: "data:image/png;base64,%%%"}, image,
	})
	if !handled || err == nil {
		t.Fatalf("incomplete batch reported success: %v", err)
	}
	saved, err := s.repo.Task(task.ID)
	if err != nil || saved.Status == model.TaskStatusSucceeded || saved.ResultJSON != "" {
		t.Fatalf("unexpected task after incomplete batch: %v", err)
	}
	cp, err := s.decodeMediaCheckpoint(saved)
	if err != nil || len(cp.Items) != 3 || cp.Items[1].ResourceID != "" {
		t.Fatalf("wrong batch checkpoint: %v", err)
	}
	if err := db.Model(task).Update("status", model.TaskStatusFailed).Error; err != nil {
		t.Fatal(err)
	}
	for _, index := range []int{0, 2} {
		resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, index))
		if err != nil || resource == nil || resource.ID != cp.Items[index].ResourceID {
			t.Fatalf("missing output %d: %v", index, err)
		}
		if err := s.repo.DeleteDetachedResources([]model.Resource{*resource}, nil); !errors.Is(err, repository.ErrResourceCleanupStillReferenced) {
			t.Fatalf("in-flight reference did not block deletion: %v", err)
		}
		if err := s.repo.BackfillTaskResourceReferences(100); err != nil {
			t.Fatal(err)
		}
		if err := s.repo.DeleteDetachedResources([]model.Resource{*resource}, nil); !errors.Is(err, repository.ErrResourceCleanupStillReferenced) {
			t.Fatalf("reference lost after rebuilding input/result index: %v", err)
		}
		// Simulate a checkpoint created before the recovery index was introduced.
		if err := db.Where("task_id = ? AND resource_id = ?", task.ID, resource.ID).Delete(&model.TaskResourceReference{}).Error; err != nil {
			t.Fatal(err)
		}
		if err := s.cleanupDetachedUserResources(task.UserID, []model.Resource{*resource}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.repo.ResourceForUser(task.UserID, resource.ID); err != nil {
			t.Fatalf("old checkpoint lost output %d: %v", index, err)
		}
	}
}

func TestMediaRecoveryInterruptedRegistrationRepairsOriginal(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	png := mediaTestPNG(t)
	name, err := s.stageInlineMedia(png)
	if err != nil {
		t.Fatal(err)
	}
	cp := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: name, MIMEType: "image/png"}}}
	if err := s.saveMediaCheckpoint(task, cp, "local_save"); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`CREATE TRIGGER reject_protection BEFORE INSERT ON task_resource_references WHEN NEW.role = 'recovery' BEGIN SELECT RAISE(ABORT, 'injected'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(t.Context(), task); err == nil {
		t.Fatal("ignored registration failure")
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	cp, err = s.decodeMediaCheckpoint(stored)
	if err != nil || cp.Items[0].TempName != name || cp.Items[0].ResourceID != "" {
		t.Fatalf("partially committed checkpoint: %v", err)
	}
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if err != nil || resource == nil || resource.Status != model.ResourceStatusReady {
		t.Fatalf("missing pre-registration resource: %v", err)
	}
	old := time.Now().Add(-10 * 24 * time.Hour)
	if err := db.Model(resource).UpdateColumn("created_at", old).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(task).UpdateColumn("updated_at", old).Error; err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(s.mediaTempPath(name), old, old); err != nil {
		t.Fatal(err)
	}
	s.cleanupDetachedResources(nil)
	if err := s.cleanupMediaStaging(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.repo.ResourceForUser(task.UserID, resource.ID); err != nil {
		t.Fatalf("upload-key protection lost: %v", err)
	}
	path := s.resourceObjectPath(resource.ObjectKey)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`DROP TRIGGER reject_protection`).Error; err != nil {
		t.Fatal(err)
	}
	result, err := s.resumeTaskMedia(t.Context(), stored)
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || !bytes.Equal(data, png) {
		t.Fatalf("lost original when ready row had no file: %v", err)
	}
	if err := s.finishTaskMediaRecovery(stored, result, nil); err != nil {
		t.Fatal(err)
	}
	var refs []model.TaskResourceReference
	if err := db.Find(&refs, "task_id = ?", task.ID).Error; err != nil || len(refs) != 1 || refs[0].Role != model.TaskResourceResult || refs[0].ResourceID != resource.ID {
		t.Fatalf("recovery reference not replaced by final result: %+v %v", refs, err)
	}
}

func TestMediaRecoveryFirstCheckpointOutageSurvivesRestart(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	if err := db.Exec(`CREATE TRIGGER reject_checkpoint BEFORE UPDATE OF media_recovery_json ON tasks BEGIN SELECT RAISE(ABORT, 'injected'); END`).Error; err != nil {
		t.Fatal(err)
	}
	_, handled, err := recoverProtocolMedia(ctx, providerConfig{}, "image", []protocol.MediaReference{{
		DataURL: "data:image/png;base64," + base64.StdEncoding.EncodeToString(mediaTestPNG(t)),
		URL:     "https://example.test/file?signature=private-signature",
	}})
	if !handled || err == nil {
		t.Fatalf("expected failed first write: %v", err)
	}
	if err := s.handleMediaRecoveryFailure(task, err); err == nil {
		t.Fatal("database outage incorrectly treated as terminal")
	}
	path := filepath.Join(s.dataDir, "media-staging", pendingMediaName(task))
	if data, err := os.ReadFile(path); err != nil || bytes.Contains(data, []byte("private-signature")) {
		t.Fatalf("missing or unencrypted recovery file: %v", err)
	}
	cp, err := s.pendingMediaCheckpoint(pendingMediaName(task))
	if err != nil || cp == nil {
		t.Fatalf("unreadable checkpoint: %v", err)
	}
	old := time.Now().Add(-10 * 24 * time.Hour)
	if err := os.Chtimes(s.mediaTempPath(cp.Items[0].TempName), old, old); err != nil {
		t.Fatal(err)
	}
	if err := s.cleanupMediaStaging(); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`DROP TRIGGER reject_checkpoint`).Error; err != nil {
		t.Fatal(err)
	}
	restarted := &Service{repo: s.repo, dataDir: s.dataDir, activeCancels: make(map[string]context.CancelFunc)}
	if err := restarted.taskWorker().processClaimedTask(task, nil); err != nil {
		t.Fatal(err)
	}
	stored, err := restarted.repo.Task(task.ID)
	if err != nil || stored.Status != model.TaskStatusSucceeded {
		t.Fatalf("failed to import pending checkpoint: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("left committed local record: %v", err)
	}
}

func TestMediaRecoveryDownloadedBytesSurviveDatabaseFailure(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	png := mediaTestPNG(t)
	var downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if downloads.Add(1) != 1 {
			w.WriteHeader(http.StatusGone)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(png)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	if err := db.Exec(`CREATE TRIGGER reject_local_stage BEFORE UPDATE ON tasks WHEN NEW.media_stage = 'local_save' BEGIN SELECT RAISE(ABORT, 'injected'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, _, err := recoverProtocolMedia(ctx, config, "image", []protocol.MediaReference{{URL: server.URL + "/once"}}); err == nil {
		t.Fatal("injected checkpoint failure not observed")
	}
	if err := db.Exec(`DROP TRIGGER reject_local_stage`).Error; err != nil {
		t.Fatal(err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.resumeTaskMedia(t.Context(), stored); err != nil || downloads.Load() != 1 {
		t.Fatalf("did not reuse completed file: calls=%d err=%v", downloads.Load(), err)
	}
}

func TestMediaRecoveryBinaryVideoCheckpoint(t *testing.T) {
	allowLoopbackProviderTest(t)
	t.Setenv("REDIS_URL", "")
	runtime, err := newPluginRuntime(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	adapter, ok := runtime.registrySnapshot().Resolve("newapi")
	if !ok {
		t.Fatal("missing video protocol")
	}
	video, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	for _, stage := range []string{"download", "local_save", "first_http_error", "uninterrupted"} {
		t.Run(stage, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			coordinator, err := platform.NewCoordinator(s.repo.Dialect())
			if err != nil {
				t.Fatal(err)
			}
			s.coordinator = coordinator
			var downloads atomic.Int32
			expected := int32(1)
			if stage == "first_http_error" {
				expected = 2
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				attempt := downloads.Add(1)
				if stage == "first_http_error" && attempt == 1 {
					w.WriteHeader(502)
					return
				}
				if r.Method != http.MethodGet || attempt != expected {
					w.WriteHeader(http.StatusGone)
					return
				}
				w.Header().Set("Content-Type", "video/mp4")
				_, _ = w.Write(video)
			}))
			defer server.Close()
			config := providerConfig{BaseURL: server.URL, InterfaceType: "newapi", Model: "sora-2"}
			task := seedMediaTask(t, db, config)
			input := canvasGenerationInput{Mode: "video", Config: config, Prompt: "test"}
			raw, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			task.Type, task.InputJSON = "canvas_video", string(raw)
			if err := db.Model(task).Select("type", "input_json").Updates(task).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Exec(fmt.Sprintf(`CREATE TRIGGER reject_video_stage BEFORE UPDATE ON tasks WHEN NEW.media_stage = '%s' BEGIN SELECT RAISE(ABORT, 'injected'); END`, stage)).Error; err != nil {
				t.Fatal(err)
			}
			ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
			_, deliveryErr := finishProtocolAdapterResult(ctx, input, adapter, protocol.GenerationRequest{Model: config.Model}, "video-1", nil, fastVideoPollPolicy())
			if downloads.Load() != 0 || (stage == "download" && !errors.Is(deliveryErr, errMediaCheckpointPending)) || (stage != "download" && !errors.Is(deliveryErr, errProtocolVideoArchiveQueued)) {
				t.Fatalf("unexpected binary video outcome before download: %v", deliveryErr)
			}
			if stage == "local_save" || stage == "first_http_error" {
				stored, err := s.repo.Task(task.ID)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = s.resumeTaskMedia(ctx, stored); err == nil || downloads.Load() != 1 {
					t.Fatal("missing injected outage", err)
				}
				var failure *mediaRecoveryError
				if stage == "first_http_error" && (!errors.As(err, &failure) || !failure.retryable || stored.ProviderRequestID != "video-1") {
					t.Fatal("first request was not recoverable", err)
				}
			}
			if err := db.Exec("DROP TRIGGER reject_video_stage").Error; err != nil {
				t.Fatal(err)
			}
			stored, err := s.repo.Task(task.ID)
			if err != nil {
				t.Fatal(err)
			}
			err = s.taskWorker().processClaimedTask(stored, nil)
			if err != nil {
				t.Fatal(err)
			}
			completed, err := s.repo.Task(task.ID)
			if err != nil || completed.Status != model.TaskStatusSucceeded || downloads.Load() != expected {
				t.Fatalf("lost binary video or downloaded again: downloads=%d err=%v", downloads.Load(), err)
			}
			resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
			if err != nil || resource == nil || resource.Size != int64(len(video)) || resource.MimeType != "video/mp4" {
				t.Fatalf("missing archived video: %v", err)
			}
		})
	}
}
