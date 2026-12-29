package app

import (
	"bytes"
	"context"
	"errors"
	"fmt"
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
	"yingce/backend/internal/repository"
)

func TestMediaRecoveryOriginalIdentity(t *testing.T) {
	items := []mediaCheckpointItem{{Reference: protocol.MediaReference{ID: "a"}}, {}, {Reference: protocol.MediaReference{URL: "https://cdn.test/c?token=old"}}}
	refs := []protocol.MediaReference{{URL: "https://cdn.test/c?token=new"}, {ID: "a", URL: "a"}, {ID: "b", URL: "b"}}
	for i, want := range []int{1, 2, 0} {
		got, err := matchOriginalReference(items, refs, i)
		if err != nil || got.URL != refs[want].URL {
			t.Fatal("reordered", i, err)
		}
	}
	refs[2].ID = "a"
	if _, err := matchOriginalReference(items, refs, 0); err == nil {
		t.Fatal("ambiguous ID")
	}
	if _, err := matchOriginalReference(make([]mediaCheckpointItem, 3), refs, 2); err == nil {
		t.Fatal("trusted position")
	}
}
func TestMediaRecoveryHistoryCorruptSibling(t *testing.T) {
	s, db, task, body := stagedDeliveryFixture(t, "image", 1, waitingCanvasNode)
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	corrupt := seedMediaTask(t, db, providerConfig{})
	corrupt.MediaRecoveryJSON = "broken"
	corrupt.ProjectID = task.ProjectID
	corrupt.Status = model.TaskStatusFailed
	if err := db.Save(corrupt).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.TaskResourceReference{TaskID: corrupt.ID, ResourceID: newID(), Role: model.TaskResourceRecovery}).Error; err != nil {
		t.Fatal(err)
	}
	other := &Service{repo: repository.New(db), dataDir: s.dataDir}
	page, err := other.TaskHistory(task.UserID, TaskListOptions{ProjectID: task.ProjectID, MediaResultsOnly: true, Limit: 10}, "")
	if err != nil || len(page.Tasks) != 2 {
		t.Fatal("history page lost", err)
	}
	for _, row := range page.Tasks {
		if row.ID == corrupt.ID && (row.CanRecoverMedia || row.MediaStage != "checkpoint_missing" || len(row.ArchivedOutputs) > 0) {
			t.Fatal("corrupt entry not isolated")
		}
		if row.ID == task.ID && len(row.ArchivedOutputs) != 1 {
			t.Fatal("healthy sibling missing")
		}
	}
	detail, err := other.Task(task.UserID, corrupt.ID)
	if err != nil || detail.CanRecoverMedia || detail.MediaStage != "checkpoint_missing" {
		t.Fatal("corrupt detail", err)
	}
}
func TestMediaRecoveryStagedDigestWriteOutage(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	original := mediaTestPNG(t)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) > 1 {
			w.WriteHeader(410)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(original)
	}))
	defer server.Close()
	task := testPartialSettlement(t, s, db, server.URL+"/once")
	row := claimOutput(t, s)
	if err := db.Exec("CREATE TRIGGER digest_down BEFORE UPDATE OF digest ON task_media_outputs WHEN NEW.digest<>'' BEGIN SELECT RAISE(ABORT,'injected'); END").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.runMediaOutput(t.Context(), row); err == nil {
		t.Fatal("missing fault")
	}
	if err := db.Exec("DROP TRIGGER digest_down").Error; err != nil {
		t.Fatal(err)
	}
	other := &Service{repo: repository.New(db), dataDir: s.dataDir}
	if err := other.repo.WakeMediaOutputs(task); err != nil {
		t.Fatal(err)
	}
	saved := claimOutput(t, other)
	if saved.StagedName == "" || saved.Digest != "" {
		t.Fatal("reservation missing")
	}
	if err := other.runMediaOutput(t.Context(), saved); err != nil || calls.Load() != 1 {
		t.Fatal("lost one-time original", err, calls.Load())
	}
}
func TestMediaRecoveryQueueIsolationAndExpiry(t *testing.T) {
	s, _ := newMediaRecoveryTestService(t)
	now := time.Now().Truncate(time.Second)
	for i, kind := range []string{"video", "image", "image", "image"} {
		cp := &mediaCheckpoint{Mode: kind, Items: []mediaCheckpointItem{{Reference: protocol.MediaReference{URL: "/origin"}}}}
		if i > 1 {
			cp.Items[0].Reference.URL = fmt.Sprintf("/file?Expires=%d", now.Add(time.Duration(5-i)*time.Minute).Unix())
		}
		if err := s.repo.SaveMediaOutputs([]model.TaskMediaOutput{mediaOutputRow(&model.Task{ID: fmt.Sprint(i), UserID: "user"}, cp, 0)}); err != nil {
			t.Fatal(err)
		}
	}
	if exp := mediaSourceExpiry("/file?X-Amz-Date=20260101T000000Z&X-Amz-Expires=60"); exp == nil || exp.Minute() != 1 {
		t.Fatal("signed expiry")
	}
	for _, i := range []int{0, 3, 2, 1} {
		kind := "image"
		if i == 0 {
			kind = "video"
		}
		row, err := s.repo.ClaimMediaOutputKind(newID(), now.Add(time.Second), kind)
		if err != nil || row == nil || row.TaskID != fmt.Sprint(i) {
			t.Fatal("blocked or out of order", i, row, err)
		}
	}
}

func TestMediaRecoveryBusySupplementPreservesBudget(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := testPartialSettlement(t, s, db, "https://unavailable.invalid/original")
	policy, err := s.runtimeConcurrencySetting()
	if err != nil {
		t.Fatal(err)
	}
	s.mediaSaves.image = policy.ImageSaveConcurrency
	row := claimOutput(t, s)
	if err := s.runMediaOutput(t.Context(), row); !errors.Is(err, errMediaRecoveryBusy) {
		t.Fatal("did not defer", err)
	}
	if again, err := s.repo.ClaimMediaOutputKind(newID(), time.Now(), "image"); err != nil || again != nil {
		t.Fatal("busy loop", err)
	}
	again, err := s.repo.ClaimMediaOutputKind(newID(), time.Now().Add(10*time.Second), "image")
	if err != nil || again == nil || again.TaskID != task.ID || again.Attempts != 1 {
		t.Fatal("busy worker spent retry", err)
	}
}
func TestMediaRecoveryExplicitOrderRefresh(t *testing.T) {
	items := []mediaCheckpointItem{{Reference: protocol.MediaReference{ExplicitZeroOrder: true}}, {Reference: protocol.MediaReference{Order: 1}}}
	refs := []protocol.MediaReference{{Order: 1, URL: "second"}, {ExplicitZeroOrder: true, URL: "first"}}
	got, err := matchOriginalReference(items, refs, 0)
	if err != nil || got.URL != "first" {
		t.Fatal("explicit zero order lost", err)
	}
	items[0].Reference = protocol.MediaReference{URL: "https://cdn.test/get?file=first&token=expired"}
	refs[1] = protocol.MediaReference{URL: "https://cdn.test/get?file=wrong&token=fresh"}
	if _, err := matchOriginalReference(items, refs, 0); err == nil {
		t.Fatal("wrong object on shared endpoint")
	}
}
func TestMediaRecoveryVideoRepairAtQuota(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, standard := range []bool{true, false} {
		t.Run(fmt.Sprint(standard), func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			t.Setenv("REDIS_URL", "")
			coordinator, err := platform.NewCoordinator(s.repo.Dialect())
			if err != nil {
				t.Fatal(err)
			}
			s.coordinator = coordinator
			task, body := stageDeliveryMedia(t, s, db, "video", 1, waitingCanvasNode)
			cp, err := s.decodeMediaCheckpoint(task)
			if err != nil {
				t.Fatal(err)
			}
			res, err := s.repo.Resource(cp.Items[0].ResourceID)
			if err != nil {
				t.Fatal(err)
			}
			path := s.resourceObjectPath(res.ObjectKey)
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "video/mp4")
				http.ServeContent(w, r, "movie.mp4", time.Time{}, bytes.NewReader(data))
			}))
			defer server.Close()
			cp.VideoResultRequest = &protocol.RequestSpec{Method: "GET", Path: "/original"}
			cp.StandardVideo = standard
			cp.SourceConfig = &providerConfig{BaseURL: server.URL}
			if err := s.saveMediaCheckpoint(task, cp, "register"); err != nil {
				t.Fatal(err)
			}
			if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			s.pendingStorage = map[string]int64{task.UserID: 1 << 60}
			if _, err := s.mediaStagingCapacity(task.UserID, 0); err == nil {
				t.Fatal("new upload quota bypassed")
			}
			if _, err := s.PrepareOriginalDownload(task.UserID, res.ID, ""); err == nil {
				t.Fatal("missing original")
			}
			if err := s.runMediaOutput(t.Context(), claimOutput(t, s)); err != nil {
				t.Fatal(err)
			}
			if err := s.checkArchivedDigest(res, cp.Items[0].SHA256); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestMediaRecoveryOriginalStreamInterrupt(t *testing.T) {
	for _, scenario := range []string{"truncated", "same_size_corruption", "cancel", "local"} {
		t.Run(scenario, func(t *testing.T) {
			s, _, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
			id := archivedTaskOutputs(*task)[0].ResourceID
			res, err := s.repo.Resource(id)
			if err != nil {
				t.Fatal(err)
			}
			digest, err := s.repo.OriginalDigest(task.UserID, id)
			if err != nil || digest == "" {
				t.Fatal("no digest", err)
			}
			data := mediaTestPNG(t)
			data[0] ^= 1
			if scenario == "local" {
				if err := os.WriteFile(s.resourceObjectPath(res.ObjectKey), data, 0600); err != nil {
					t.Fatal(err)
				}
				delivery, err := s.PrepareOriginalDownload(task.UserID, id, "")
				if err != nil {
					t.Fatal(err)
				}
				defer delivery.Stream.Body.Close()
				if n, err := io.Copy(io.Discard, delivery.Stream.Body); !errors.Is(err, errMediaObjectMissing) || n >= res.Size {
					t.Fatal("corruption undetected", n, err)
				}
			} else {
				if scenario == "truncated" {
					data = data[:len(data)-1]
				}
				stream := &ResourceStream{Resource: res, StatusCode: 200, ContentLength: res.Size, Body: io.NopCloser(bytes.NewReader(data))}
				if err := checkOriginalStream(stream, digest, "", func(err error) error { return errors.Join(err, s.repo.RequestOriginalRepair(task.UserID, id)) }); err != nil {
					t.Fatal(err)
				}
				if scenario == "cancel" {
					stream.Body.Close()
					if row, err := s.repo.ClaimMediaOutput(newID(), time.Now()); err != nil || row != nil {
						t.Fatal("cancellation queued repair", err)
					}
					return
				}
				if _, err := io.ReadAll(stream.Body); err == nil {
					t.Fatal("truncated stream accepted")
				}
			}
			if claimOutput(t, s).ResourceID != id {
				t.Fatal("wrong repair")
			}
		})
	}
}

func TestMediaRecoverySlotRefreshFromOriginal(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	t.Setenv("REDIS_URL", "")
	coordinator, err := platform.NewCoordinator(s.repo.Dialect())
	if err != nil {
		t.Fatal(err)
	}
	s.coordinator = coordinator
	data, err := os.ReadFile("testdata/rotation-90.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" {
			t.Error("regenerated")
		}
		switch r.URL.Path {
		case "/v1/contents/generations/tasks/job":
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"id":"job","status":"succeeded","content":{"video_url":%q}}`, server.URL+"/original")
		case "/original":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write(data)
		default:
			t.Error(r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL, InterfaceType: "volcengine-ark-video", Model: "doubao-seedance-test"}
	task := seedMediaTask(t, db, config)
	task.Type = "canvas_video"
	if err := db.Save(task).Error; err != nil {
		t.Fatal(err)
	}
	cp := &mediaCheckpoint{Mode: "video", SourceTaskID: "job", LegacyPoll: "ark", Items: []mediaCheckpointItem{{}}, StartedAt: time.Now()}
	if err := s.saveMediaCheckpoint(task, cp, "download"); err != nil {
		t.Fatal(err)
	}
	output, err := s.materializeTaskMedia(t.Context(), task, config, cp)
	if err != nil || output["video"] == nil {
		t.Fatal("did not query original", err)
	}
}

func TestMediaRecoverySlotDirectAdapters(t *testing.T) {
	imgs, err := imageDataURLs(imageResponse{Data: []map[string]any{{"url": "a"}, nil, {"url": "c"}}})
	if err != nil || len(imgs) != 3 || imgs[1] != nil || imgs[2]["dataUrl"] != "c" {
		t.Fatal("direct image response compacted", err)
	}
	parts := []any{map[string]any{"text": "caption"}, map[string]any{"inlineData": map[string]any{"data": "bad!"}}, map[string]any{"fileData": map[string]any{"fileUri": "last"}}}
	imgs, err = geminiImageDataURLs(map[string]any{"candidates": []any{map[string]any{"content": map[string]any{"parts": parts}}}})
	if err != nil || len(imgs) != 2 || imgs[0] != nil || imgs[1]["dataUrl"] != "last" {
		t.Fatal("gemini image response compacted", err)
	}
}

func TestMediaRecoverySlotInlineFallback(t *testing.T) {
	allowLoopbackProviderTest(t)
	s, db := newMediaRecoveryTestService(t)
	data := mediaTestPNG(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	config := providerConfig{BaseURL: server.URL}
	task := seedMediaTask(t, db, config)
	cp := &mediaCheckpoint{Mode: "image", StartedAt: time.Now()}
	refs := []protocol.MediaReference{{URL: "/a", DataURL: "data:text/plain;base64,YQ=="}, {URL: "/b", DataURL: "data:image/png;base64,!"}}
	if err := s.stageProtocolMediaReferences(context.Background(), task, cp, refs); err != nil {
		t.Fatal(err)
	}
	if _, err := s.materializeTaskMedia(t.Context(), task, config, cp); err != nil {
		t.Fatal(err)
	}
	for _, item := range cp.Items {
		if item.ResourceID == "" {
			t.Fatal("good URL lost")
		}
	}
}
