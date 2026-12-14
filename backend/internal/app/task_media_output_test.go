package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func claimOutput(t *testing.T, s *Service) *model.TaskMediaOutput {
	t.Helper()
	row, err := s.repo.ClaimMediaOutput(newID(), time.Now())
	if err != nil || row == nil {
		t.Fatal("output not scheduled", err)
	}
	return row
}

func TestMediaRecoveryComplimentaryOutputAfterRestart(t *testing.T) {
	allowLoopbackProviderTest(t)
	var calls atomic.Int32
	original := mediaTestPNG(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/original" {
			t.Error("unexpected request")
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(original)
	}))
	defer server.Close()
	s, db := newMediaRecoveryTestService(t)
	task := testPartialSettlement(t, s, db, server.URL+"/original")
	row := claimOutput(t, s)
	if row.OutputIndex != 1 || row.State != model.MediaSupplement {
		t.Fatal("wrong missing index")
	}
	if concurrent, err := s.repo.ClaimMediaOutput(newID(), time.Now()); err != nil || concurrent != nil {
		t.Fatal("lease not fenced", err)
	}
	if err := db.Exec("CREATE TRIGGER fail_supplement BEFORE UPDATE OF complimentary_at ON task_media_outputs BEGIN SELECT RAISE(ABORT, 'injected'); END").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.runMediaOutput(t.Context(), row); err == nil {
		t.Fatal("ignored failed transaction")
	}
	if calls.Load() != 1 {
		t.Fatal("did not retrieve original", calls.Load())
	}
	if err := db.Exec("DROP TRIGGER fail_supplement").Error; err != nil {
		t.Fatal(err)
	}
	client := &Service{repo: repository.New(db), dataDir: s.dataDir}
	detail, err := client.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 2 {
		t.Fatal("published before commit", err)
	}
	if err := s.repo.WakeMediaOutputs(task); err != nil {
		t.Fatal(err)
	}
	retry := claimOutput(t, client)
	if err := s.repo.FinishMediaOutput(row, "", nil); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatal("late worker committed", err)
	}
	if err := client.runMediaOutput(t.Context(), retry); err != nil {
		t.Fatal(err)
	}
	detail, err = s.Task(task.UserID, task.ID)
	if err != nil || len(detail.ArchivedOutputs) != 3 || detail.ArchivedOutputs[1].OutputIndex != 1 || detail.Status != model.TaskStatusSucceeded || calls.Load() != 1 {
		t.Fatal("missing recovered output", err, calls.Load())
	}
	var record model.TaskMediaOutput
	if err := db.Where("task_id=? AND output_index=1", task.ID).Take(&record).Error; err != nil || record.ComplimentaryAt == nil || record.ResourceID != detail.ArchivedOutputs[1].ResourceID || record.State != model.MediaArchived {
		t.Fatal("missing free supplement receipt", err)
	}
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil || order.ActualAmountMicrocredits != 200 || order.RefundedAmountMicrocredits != 100 || len(order.ImageUsage.Outputs) != 2 {
		t.Fatal("order changed", err)
	}
	if again, err := s.repo.ClaimMediaOutput(newID(), time.Now()); err != nil || again != nil {
		t.Fatal("supplement repeated", err)
	}
}

func TestMediaRecoverySupplementRechecksSettlement(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := testPartialSettlement(t, s, db, "https://invalid.example/original")
	if err := db.Model(&model.BillingOrder{}).Where("id=?", task.BillingOrderID).Update("status", model.BillingStatusRefunded).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.runMediaOutput(t.Context(), claimOutput(t, s)); !errors.Is(err, repository.ErrTaskStateConflict) {
		t.Fatal("refunded order was replayed", err)
	}
	if r, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 1)); err != nil || r != nil {
		t.Fatal("unexpected chargeable result", err)
	}
}

func TestMediaRecoverySupplementPostgres(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newProjectNameConflictPostgresService(t)
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	s.dataDir = t.TempDir()
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	image := mediaTestPNG(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(image)
	}))
	defer server.Close()
	task := testPartialSettlement(t, s, db, server.URL+"/original")
	monitor, err := s.repo.MediaDeliveryMonitor(time.Now(), 10, 0)
	if err != nil || len(monitor.Items) != 1 || monitor.Items[0].Phase != "original" || monitor.Items[0].Reason != "supplement" {
		t.Fatal("missing monitor entry", monitor, err)
	}
	if err := s.runMediaOutput(t.Context(), claimOutput(t, s)); err != nil {
		t.Fatal(err)
	}
	page, err := s.TaskHistory(task.UserID, TaskListOptions{ProjectID: task.ProjectID, MediaResultsOnly: true, Limit: 10}, "")
	if err != nil || len(page.Tasks) != 1 || len(page.Tasks[0].ArchivedOutputs) != 3 {
		t.Fatal("missing history", err)
	}
}

func TestMediaRecoveryExpiryAndFailedBatchRepair(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			data, mime := mediaTestPNG(t), "image/png"
			if kind == "video" {
				var err error
				data, err = os.ReadFile("testdata/rotation-90.mp4")
				if err != nil {
					t.Fatal(err)
				}
				mime = "video/mp4"
			}
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n := hits.Add(1)
				if n <= 3 && r.URL.Path != []string{"/soon", "/later", "/missing"}[n-1] {
					t.Errorf("download %d: %s", n, r.URL.Path)
				}
				if r.URL.Path == "/missing" {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				w.Header().Set("Content-Type", mime)
				_, _ = w.Write(data)
			}))
			defer server.Close()
			config := providerConfig{BaseURL: server.URL}
			task := seedMediaTask(t, db, config)
			task.Type, task.ProjectID = "canvas_"+kind, "canvas"
			if err := db.Save(task).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Create(&model.CanvasProject{ID: task.ProjectID, UserID: task.UserID, PayloadJSON: "{}"}).Error; err != nil {
				t.Fatal(err)
			}
			cp := &mediaCheckpoint{Mode: kind, Items: make([]mediaCheckpointItem, 3)}
			cp.Items[0].Reference.URL = server.URL + "/missing"
			cp.Items[1].Reference.URL = server.URL + "/later?Expires=" + strconv.FormatInt(time.Now().Add(time.Hour).Unix(), 10)
			cp.Items[2].Reference.URL = server.URL + "/soon?Expires=" + strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10)
			if _, err := s.materializeTaskMedia(t.Context(), task, config, cp); err == nil || hits.Load() != 3 || cp.Items[0].ResourceID != "" {
				t.Fatal("missing output did not fail independently", err, hits.Load())
			}
			order := model.BillingOrder{ID: newID(), TaskID: task.ID, UserID: task.UserID, Status: model.BillingStatusSettled, IdempotencyKey: newID(), Capability: kind, BillingMode: "fixed"}
			if err := db.Create(&order).Error; err != nil {
				t.Fatal(err)
			}
			if err := db.Model(task).Updates(map[string]any{"status": model.TaskStatusFailed, "media_stage": "download", "lease_owner": "", "billing_order_id": order.ID}).Error; err != nil {
				t.Fatal(err)
			}
			other := &Service{repo: repository.New(db), dataDir: s.dataDir}
			for _, index := range []int{1, 2} {
				item := cp.Items[index]
				resource, err := other.repo.Resource(item.ResourceID)
				if err != nil || resource.UploadKey == nil || *resource.UploadKey != *mediaUploadKey(task.ID, index) {
					t.Fatal("changed output identity", index, err)
				}
				if err := os.Remove(other.resourceObjectPath(resource.ObjectKey)); err != nil {
					t.Fatal(err)
				}
				if index == 1 {
					if err := other.advanceMediaAudit(t.Context(), &mediaAuditCursor{}); err != nil {
						t.Fatal(err)
					}
				} else if _, err := other.PrepareOriginalDownload(task.UserID, resource.ID, ""); err == nil {
					t.Fatal("missing object served")
				}
				row := claimOutput(t, other)
				if row.OutputIndex != index || row.State != model.MediaRepair {
					t.Fatal("wrong repair", row.OutputIndex, row.State)
				}
				if err := other.runMediaOutput(t.Context(), row); err != nil {
					t.Fatal(err)
				}
				if err := other.checkArchivedDigest(resource, item.SHA256); err != nil {
					t.Fatal(err)
				}
			}
			stored, err := other.repo.Task(task.ID)
			if err != nil || stored.Status != model.TaskStatusFailed || stored.MediaStage != "download" || hits.Load() != 5 {
				t.Fatal("repair modified failed batch", err)
			}
			if row, err := other.repo.ClaimMediaOutput(newID(), time.Now()); err != nil || row != nil {
				t.Fatal("unexpected free supplement", err)
			}
			if err := other.repo.RequestOriginalRepair(task.UserID, cp.Items[1].ResourceID); err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&order).Update("status", model.BillingStatusRefunded).Error; err != nil {
				t.Fatal(err)
			}
			if err := other.runMediaOutput(t.Context(), claimOutput(t, other)); !errors.Is(err, repository.ErrTaskStateConflict) {
				t.Fatal("repair ignored refund after scheduling", err)
			}
		})
	}
}

func TestMediaAuditRepairRefusesWrongBytes(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, kind := range []string{"image", "video"} {
		t.Run(kind, func(t *testing.T) {
			s, db, task, body := stagedDeliveryFixture(t, kind, 1, waitingCanvasNode)
			cp, err := s.decodeMediaCheckpoint(task)
			if err != nil {
				t.Fatal(err)
			}
			resource, err := s.repo.Resource(cp.Items[0].ResourceID)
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
			var hits atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", resource.MimeType)
				if hits.Add(1) == 1 {
					_, _ = w.Write(bad)
					return
				}
				_, _ = w.Write(data)
			}))
			defer server.Close()
			cp.Items[0].Reference.URL = server.URL + "/original"
			if err := s.saveMediaCheckpoint(task, cp, "register"); err != nil {
				t.Fatal(err)
			}
			if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if _, err := s.PrepareOriginalDownload(task.UserID, resource.ID, ""); err == nil {
				t.Fatal("missing object served")
			}
			row := claimOutput(t, s)
			if err := s.runMediaOutput(t.Context(), row); !errors.Is(err, errMediaObjectMissing) {
				t.Fatal("digest mismatch accepted", err)
			}
			if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("wrong bytes published", err)
			}
			if err := s.repo.WakeMediaOutputs(task); err != nil {
				t.Fatal(err)
			}
			other := &Service{repo: repository.New(db), dataDir: s.dataDir}
			if err := other.runMediaOutput(t.Context(), claimOutput(t, other)); err != nil {
				t.Fatal(err)
			}
			if err := s.checkArchivedDigest(resource, cp.Items[0].SHA256); err != nil {
				t.Fatal(err)
			}
			if _, err := other.PrepareOriginalDownload("other-user", resource.ID, ""); err == nil {
				t.Fatal("cross-user leak")
			}
		})
	}
}

func TestResourceOffloadCleanupSkipsBlockedPage(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	var jobs []model.ResourceOffloadJob
	for i := range 51 {
		job := model.ResourceOffloadJob{ID: newID(), ResourceID: newID(), UserID: "owner", Size: 5, LocalObjectKey: newID(), Status: model.ResourceOffloadStatusDone, LocalDeleteAfter: ptr(time.Now().Add(time.Duration(i-60) * time.Minute))}
		if i < 50 {
			if err := writeLocalResourceObject(s.resourceObjectPath(job.LocalObjectKey), bytes.NewReader([]byte("saved"))); err != nil {
				t.Fatal(err)
			}
		}
		jobs = append(jobs, job)
	}
	if err := db.Create(&jobs).Error; err != nil {
		t.Fatal(err)
	}
	s.cleanupOffloadedLocalFiles()
	due, err := s.repo.DueResourceOffloadCleanups(time.Now(), 50)
	if err != nil || len(due) != 1 || due[0].ID != jobs[50].ID {
		t.Fatal("blocked cleanup", len(due), err)
	}
	s.cleanupOffloadedLocalFiles()
	if size, err := s.repo.LocalFallbackBytes(); err != nil || size != 250 {
		t.Fatal("incorrect retained budget", size, err)
	}
}

func TestMediaRecoveryOriginalURLTemporary404(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	data := mediaTestPNG(t)
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hits.Add(1) == 1 {
			w.WriteHeader(404)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	task.ProjectID = "canvas"
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.CanvasProject{ID: task.ProjectID, UserID: task.UserID, PayloadJSON: "{}"}).Error; err != nil {
		t.Fatal(err)
	}
	cp := &mediaCheckpoint{Mode: "image", Items: []mediaCheckpointItem{{}}}
	cp.Items[0].Reference.URL = server.URL + "/file"
	if err := s.saveMediaCheckpoint(task, cp, "download"); err != nil {
		t.Fatal(err)
	}
	_, err := s.resumeTaskMedia(t.Context(), task)
	var failure *mediaRecoveryError
	if !errors.As(err, &failure) || !failure.retryable {
		t.Fatal("404 terminal", err)
	}
	cp, err = s.decodeMediaCheckpoint(task)
	if err != nil || cp.Items[0].Failures != 1 || cp.Items[0].DownloadSince.IsZero() {
		t.Fatal("lost per-output retry", err)
	}
	result, err := s.resumeTaskMedia(t.Context(), task)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(result)
	if err != nil || len(body) == 0 || hits.Load() != 2 {
		t.Fatal("did not retry original", err)
	}
}
