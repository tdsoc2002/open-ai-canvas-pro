package app

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
)

func TestMediaRecoveryPartialSettlementAtomic(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	testPartialSettlement(t, s, db, "")
}

func testPartialSettlement(t *testing.T, s *Service, db *gorm.DB, source string) *model.Task {
	t.Helper()
	task := seedMediaTask(t, db, providerConfig{})
	task.ProjectID = "canvas"
	if err := db.Create(&model.CanvasProject{ID: task.ProjectID, UserID: task.UserID, Title: "canvas", PayloadJSON: "{}"}).Error; err != nil {
		t.Fatal(err)
	}
	order := model.BillingOrder{ID: newID(), TaskID: task.ID, UserID: task.UserID, IdempotencyKey: newID(), Capability: "image", BillingMode: "image_usage", MultiplierBasisPoints: 10000, AmountMicrocredits: 300, ReservedAmountMicrocredits: 300, ImageMaxOutputImages: 3, Status: model.BillingStatusReserved, ImagePricing: &model.ImagePricing{OutputTiers: []model.ImagePriceTier{{MaxPixels: 100, UnitPriceMicrocredits: 100}}}}
	if err := db.Create(&model.CreditAccount{UserID: task.UserID, AvailableMicrocredits: 2000}).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.repo.ReserveBillingOrder(&order); err != nil {
		t.Fatal(err)
	}
	task.BillingOrderID = order.ID
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	image := protocol.MediaReference{DataURL: dataURL("image/png", mediaTestPNG(t))}
	result := &protocol.Result{Images: []protocol.MediaReference{image, {DataURL: "data:text/plain;base64,YQ=="}, image}, Usage: map[string]any{"generated_images": 3}}
	_, failure := finishProtocolAdapterResult(ctx, canvasGenerationInput{Mode: "image"}, protocol.UnavailableAdapter{}, protocol.GenerationRequest{}, "original", result, videoPollPolicy{})
	if failure == nil {
		t.Fatal("reported complete despite missing output")
	}
	// 首次返回的内联原件损坏，补交来源在第一次归档尝试之后才可用。
	if source != "" {
		latest, err := s.repo.Task(task.ID)
		if err != nil {
			t.Fatal(err)
		}
		cp, err := s.decodeMediaCheckpoint(latest)
		if err != nil {
			t.Fatal(err)
		}
		cp.Items[1].Reference.URL = source
		if err := s.saveMediaCheckpoint(latest, cp, "download"); err != nil {
			t.Fatal(err)
		}
	}
	stale := *task
	if err := s.handleMediaRecoveryFailure(task, failure); err != nil {
		t.Fatal(err)
	}
	if task.MediaStage != "partial" || task.Status != model.TaskStatusFailed {
		t.Fatal(task.MediaStage, task.Status)
	}
	if err := s.handleMediaRecoveryFailure(&stale, failure); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatal("stale worker changed billing", err)
	}
	if _, err := s.RecoverTaskMedia(task.UserID, task.ID); err == nil {
		t.Fatal("replayed settled order")
	}
	saved, err := s.repo.BillingOrder(order.ID)
	if err != nil || saved.Status != model.BillingStatusSettled || saved.ActualAmountMicrocredits != 200 || saved.RefundedAmountMicrocredits != 100 || len(saved.ImageUsage.Outputs) != 2 || saved.ImageUsage.Outputs[1].Index != 2 {
		t.Fatal("wrong charge", err)
	}
	detail, err := s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 2 || detail.ArchivedOutputs[1].OutputIndex != 2 || detail.CanRecoverMedia {
		t.Fatal("missing partial outputs", err)
	}
	return task
}

func TestMediaFallbackDiskReserve(t *testing.T) {
	allowLoopbackProviderTest(t)
	for stage, reason := range map[string]string{"upload": "云存储上传失败", "register": "云存储回读失败"} {
		t.Run(stage, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			data := mediaTestPNG(t)
			disk := SystemPerformanceDisk{Available: true, Writable: true, FreeBytes: 5<<30 + uint64(len(data))}
			s.fallbackDisk = func(string) SystemPerformanceDisk { return disk }
			if err := s.localFallbackRefusal(&model.Resource{Provider: "aliyun", Size: int64(len(data))}); err != nil {
				t.Fatalf("exactly 5 GiB remaining should be allowed: %v", err)
			}
			disk.FreeBytes--
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if stage == "register" && r.Method == http.MethodPut {
					_, _ = io.Copy(io.Discard, r.Body)
					w.WriteHeader(http.StatusOK)
					return
				}
				w.WriteHeader(http.StatusForbidden)
			}))
			defer server.Close()
			seedPlatformOSS(t, db, server.URL)
			task := seedMediaTask(t, db, providerConfig{})
			name, err := s.stageInlineMedia(data)
			if err != nil {
				t.Fatal(err)
			}
			cp := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{TempName: name, MIMEType: "image/png"}}}
			if err := s.saveMediaCheckpoint(task, cp, "local_save"); err != nil {
				t.Fatal(err)
			}
			_, err = s.materializeTaskMedia(t.Context(), task, providerConfig{}, cp)
			var failure *mediaRecoveryError
			if !errors.As(err, &failure) || failure.stage != stage || !errors.Is(err, errFallbackDiskSpace) {
				t.Fatalf("expected disk reserve refusal during %s, got %v", stage, err)
			}
			message := s.UserFacingErrorMessage(err)
			if !strings.Contains(message, reason) || !strings.Contains(message, "磁盘空间不足") || !strings.Contains(message, "5 GiB") || strings.Contains(message, server.URL) {
				t.Fatalf("unexpected message: %s", message)
			}
			if saved, err := os.ReadFile(s.mediaTempPath(name)); err != nil || !bytes.Equal(saved, data) {
				t.Fatal("staged original missing or changed", err)
			}
		})
	}
}

func TestMediaRecoveryReadbackFailureKeepsLocalOriginal(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			s.fallbackDisk = func(string) SystemPerformanceDisk {
				return SystemPerformanceDisk{Available: true, Writable: true, FreeBytes: 6 << 30}
			}
			var reads atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "PUT" {
					_, _ = io.Copy(io.Discard, r.Body)
					w.WriteHeader(200)
					return
				}
				reads.Add(1)
				w.WriteHeader(403)
			}))
			defer server.Close()
			seedPlatformOSS(t, db, server.URL)
			task, _ := stageDeliveryMedia(t, s, db, kind, 1, waitingCanvasNode)
			cp, err := s.decodeMediaCheckpoint(task)
			if err != nil {
				t.Fatal(err)
			}
			resource, err := s.repo.Resource(cp.Items[0].ResourceID)
			if err != nil || resource.Provider != "local" || reads.Load() == 0 {
				t.Fatal("did not retain local original", err)
			}
			if err := s.checkArchivedDigest(resource, cp.Items[0].SHA256); err != nil {
				t.Fatal(err)
			}
			job, err := s.repo.ClaimNextResourceOffloadJob("expired", time.Minute)
			if err != nil || job != nil {
				t.Fatal("expected delayed offload", err)
			}
			if err := db.Model(&model.ResourceOffloadJob{}).Where("resource_id=?", resource.ID).Update("next_attempt_at", time.Now().Add(-time.Minute)).Error; err != nil {
				t.Fatal(err)
			}
			job, err = s.repo.ClaimNextResourceOffloadJob("expired", -time.Second)
			if err != nil || job == nil {
				t.Fatal("missing offload", err)
			}
			if err := s.repo.CompleteVerifiedOffload(job, "expired", "", "", time.Now()); !errors.Is(err, repository.ErrTaskStateConflict) {
				t.Fatal("expired worker switched original", err)
			}
		})
	}
}

func TestMediaAuditDetectsSameSizeCorruptionAndResumes(t *testing.T) {
	s, _, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	resource, err := s.repo.Resource(archivedTaskOutputs(*task)[0].ResourceID)
	if err != nil {
		t.Fatal(err)
	}
	path := s.resourceObjectPath(resource.ObjectKey)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	bad := bytes.Clone(data)
	bad[len(bad)-1] ^= 1
	if err := os.WriteFile(path, bad, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.advanceMediaAudit(t.Context(), &mediaAuditCursor{}); err != nil {
		t.Fatal(err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil || stored.MediaStage != "original_unreadable" {
		t.Fatal("same-size corruption missed", err)
	}
	if err := s.auditOriginals(t.Context(), []model.Task{*stored}, false); err != nil {
		t.Fatal(err)
	}
	stored, err = s.repo.Task(task.ID)
	if err != nil || stored.MediaStage != "original_unreadable" {
		t.Fatal("shallow check cleared corruption", err)
	}
	cursor := mediaAuditCursor{Fast: "fast", Deep: "deep"}
	if err := s.saveMediaAuditCursor(cursor); err != nil {
		t.Fatal(err)
	}
	if got := (&Service{dataDir: s.dataDir}).readMediaAuditCursor(); got != cursor {
		t.Fatal("lost audit progress")
	}
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.advanceMediaAudit(t.Context(), &mediaAuditCursor{}); err != nil {
		t.Fatal(err)
	}
	stored, err = s.repo.Task(task.ID)
	if err != nil || stored.MediaStage != "completed" {
		t.Fatal("healthy original not restored", err)
	}
}

func TestTaskOriginalDownloadOwnerAndBytes(t *testing.T) {
	s, _, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	id := archivedTaskOutputs(*task)[0].ResourceID
	if _, err := s.PrepareOriginalDownload("other", id, ""); err == nil {
		t.Fatal("foreign download")
	}
	delivery, err := s.PrepareOriginalDownload(task.UserID, id, "")
	if err != nil {
		t.Fatal(err)
	}
	defer delivery.Stream.Body.Close()
	data, err := io.ReadAll(delivery.Stream.Body)
	if err != nil || !bytes.Equal(data, mediaTestPNG(t)) || delivery.Access.URL != "" {
		t.Fatal("wrong original", err)
	}
}

type imageResultEndpoint struct{ protocol.UnavailableAdapter }

func (imageResultEndpoint) ResultAvailable() bool { return true }
func (imageResultEndpoint) BuildResult(context.Context, protocol.PollContext) (protocol.RequestSpec, error) {
	return protocol.RequestSpec{Method: "GET", Path: "/original"}, nil
}

func TestProtocolImageResultCheckpointBeforeDownload(t *testing.T) {
	for _, status := range []int{503, 404, 403, 200} {
		t.Run(http.StatusText(status), func(t *testing.T) { testProtocolImageRecovery(t, status) })
	}
}
func testProtocolImageRecovery(t *testing.T, status int) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	t.Setenv("REDIS_URL", "")
	coordinator, coordErr := platform.NewCoordinator(s.repo.Dialect())
	if coordErr != nil {
		t.Fatal(coordErr)
	}
	s.coordinator = coordinator
	var hits atomic.Int32
	data := mediaTestPNG(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/v1/original" {
			t.Error("unexpected generation", r.Method, r.URL.Path)
			w.WriteHeader(400)
			return
		}
		if hits.Add(1) == 1 {
			if status == 200 {
				w.Header().Set("Content-Type", "image/png")
				_, _ = w.Write(data[:len(data)/2])
				return
			}
			w.WriteHeader(status)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	_, err := finishProtocolAdapterResult(ctx, canvasGenerationInput{Mode: "image", Config: config}, imageResultEndpoint{}, protocol.GenerationRequest{}, "upstream", nil, videoPollPolicy{})
	if err == nil {
		t.Fatal("expected unavailable endpoint")
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil || stored.ProviderRequestID != "upstream" || stored.MediaRecoveryJSON == "" {
		t.Fatal("lost original result request", err)
	}
	out, err := s.resumeTaskMedia(t.Context(), stored)
	if err != nil || out["images"] == nil || hits.Load() != 2 {
		t.Fatal("failed to resume original request", err, hits.Load())
	}
}

func TestMediaRecoveryLegacySeedanceResumesWithoutCreate(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	t.Setenv("REDIS_URL", "")
	coordinator, coordErr := platform.NewCoordinator(s.repo.Dialect())
	if coordErr != nil {
		t.Fatal(coordErr)
	}
	s.coordinator = coordinator
	original, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var polls, downloads atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("unexpected generation")
			w.WriteHeader(400)
			return
		}
		switch r.URL.Path {
		case "/v1/videos/original":
			polls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"original","status":"succeeded","video_url":"/clip.mp4"}`)
		case "/clip.mp4":
			if downloads.Add(1) == 1 {
				w.WriteHeader(503)
				return
			}
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(original)
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(400)
		}
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	task.Type, task.ProviderRequestID = "canvas_video", "original"
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
	_, err = runSeedanceVideosTask(ctx, canvasGenerationInput{Mode: "video", Config: config}, fastVideoPollPolicy())
	var failure *mediaRecoveryError
	if !errors.As(err, &failure) || failure.stage != "download" {
		t.Fatal("download did not transfer to archive", err)
	}
	stored, err := s.repo.Task(task.ID)
	if err != nil || stored.MediaRecoveryJSON == "" {
		t.Fatal("missing checkpoint", err)
	}
	out, err := s.resumeTaskMedia(t.Context(), stored)
	if err != nil || out["video"] == nil || polls.Load() != 1 || downloads.Load() != 2 {
		t.Fatal("could not recover original", err, polls.Load(), downloads.Load())
	}
}
