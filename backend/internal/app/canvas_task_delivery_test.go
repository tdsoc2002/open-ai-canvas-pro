package app

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func archivedDeliveryFixture(t *testing.T, count int, initialNodes string) (*Service, *gorm.DB, *model.Task) {
	t.Helper()
	s, db, task, body := stagedDeliveryFixture(t, "image", count, initialNodes)
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	return s, db, task
}

func stagedDeliveryFixture(t *testing.T, kind string, count int, initialNodes string) (*Service, *gorm.DB, *model.Task, []byte) {
	t.Helper()
	s, db := newMediaRecoveryTestService(t)
	task, body := stageDeliveryMedia(t, s, db, kind, count, initialNodes)
	return s, db, task, body
}

func stageDeliveryMedia(t *testing.T, s *Service, db *gorm.DB, kind string, count int, initialNodes string) (*model.Task, []byte) {
	t.Helper()
	task := seedMediaTask(t, db, providerConfig{})
	task.ProjectID = "canvas"
	task.Type = "canvas_" + kind
	task.InputJSON = `{"mode":"` + kind + `","metadata":{"nodeId":"original"}}`
	if err := db.Model(task).Select("project_id", "type", "input_json").Updates(task).Error; err != nil {
		t.Fatal(err)
	}
	canvas := model.CanvasProject{ID: task.ProjectID, UserID: task.UserID, Title: "board", Revision: 1,
		PayloadJSON: `{"id":"canvas","title":"board","nodes":` + strings.ReplaceAll(initialNodes, "$task", task.ID) + `,"connections":[],"chatSessions":[]}`}
	if err := db.Create(&canvas).Error; err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: kind, StartedAt: time.Now()}
	data, mime := mediaTestPNG(t), "image/png"
	if kind == "video" {
		var err error
		data, err = os.ReadFile("testdata/rotation-90.mp4")
		if err != nil {
			t.Fatal(err)
		}
		mime = "video/mp4"
	}
	for range count {
		name, err := s.stageInlineMedia(data)
		if err != nil {
			t.Fatal(err)
		}
		checkpoint.Items = append(checkpoint.Items, mediaCheckpointItem{TempName: name, MIMEType: mime})
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "local_save"); err != nil {
		t.Fatal(err)
	}
	output, err := s.materializeTaskMedia(t.Context(), task, providerConfig{}, checkpoint)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(output)
	if err != nil {
		t.Fatal(err)
	}
	return task, body
}

const waitingCanvasNode = `[{"id":"original","type":"image","title":"保留标题","position":{"x":31,"y":50},"width":320,"height":240,"metadata":{"status":"loading","taskId":"$task","prompt":"保留提示词"}}]`

func TestCanvasTaskDeliveryKeepsRequestedAndOriginalSize(t *testing.T) {
	raw := `{"mode":"image","config":{"size":"1024x1024"}}`
	if canvasSubmissionFromInput(raw).RequestedSize != "1024x1024" {
		t.Fatal("接单未读取本次请求尺寸")
	}
	task := model.Task{ID: "a", Type: "canvas_image", InputJSON: publicTaskInputJSON(raw)}
	m := map[string]any{"size": "2048x2048", "storageKey": "resource:result", "naturalWidth": 1254, "naturalHeight": 1254}
	recordDeliveryVersion(m, task, canvasSubmissionFromInput(task.InputJSON).RequestedSize)
	version := m["mediaVersions"].([]any)[0].(map[string]any)
	if m["size"] != "2048x2048" || version["generation"].(map[string]any)["size"] != "1024x1024" || version["media"].(map[string]any)["naturalWidth"] != 1254 {
		t.Fatalf("请求、输出尺寸与当前设置互相覆盖: %v", m)
	}
}

func TestCanvasTaskDeliveryWithoutRequestedSize(t *testing.T) {
	task := model.Task{ID: "b", Type: "canvas_image", InputJSON: `{"config":{},"generationParameters":{"size":"512x512"}}`}
	m := map[string]any{"size": "1024x1024", "storageKey": "resource:result", "naturalWidth": 2048, "naturalHeight": 2048}
	recordDeliveryVersion(m, task, canvasSubmissionFromInput(task.InputJSON).RequestedSize)
	version := m["mediaVersions"].([]any)[0].(map[string]any)
	if _, ok := version["generation"].(map[string]any)["size"]; ok || m["size"] != "1024x1024" {
		t.Fatalf("未指定尺寸的任务误记录了用户后续设置: %v", m)
	}
}

func TestCanvasTaskDeliveryPostgres(t *testing.T) {
	s, db := newProjectNameConflictPostgresService(t)
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	s.dataDir = t.TempDir()
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	// PostgreSQL 的接单依赖行锁和嵌套事务，不能只覆盖已绑定的历史节点。
	placeholder := strings.ReplaceAll(waitingCanvasNode, `"taskId":"$task"`, `"taskClientOperationId":"pg-op","serverDelivery":true`)
	project := model.CanvasProject{ID: "pg-target", UserID: "media-user", Title: "board", Revision: 1, PayloadJSON: `{"id":"pg-target","title":"board","nodes":` + placeholder + `,"connections":[],"chatSessions":[]}`}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	policy, err := s.RuntimePolicy()
	if err != nil {
		t.Fatal(err)
	}
	incoming := model.Task{ID: newID(), UserID: project.UserID, ProjectID: project.ID, Type: "canvas_image", Status: model.TaskStatusQueued, InputJSON: `{"mode":"image","metadata":{"serverDelivery":true,"clientOperationId":"pg-op","nodeId":"original"}}`}
	if err := s.createTaskWithinStorageQuota(&incoming, nil, policy); err != nil {
		t.Fatal(err)
	}
	bound, err := s.repo.CanvasProjectForUser(project.UserID, project.ID)
	if err != nil || bound.Revision != 2 || !strings.Contains(bound.PayloadJSON, incoming.ID) {
		t.Fatal("事务未绑定生成任务", err)
	}
	incoming.ID = newID()
	if err := s.createTaskWithinStorageQuota(&incoming, nil, policy); err == nil {
		t.Fatal("已绑定的节点被二次接单")
	}
	task, body := stageDeliveryMedia(t, s, db, "image", 3, waitingCanvasNode)
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	if monitor, err := s.AdminMediaDeliveries(&model.User{Role: model.UserRoleAdmin}, 1, 20); err != nil || monitor.Total != 1 || len(monitor.Items) != 1 || monitor.Items[0].TaskID != task.ID {
		t.Fatal("交付监控异常", monitor, err)
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed || job.Revision != 2 {
		t.Fatal("多图交付未确认", job, err)
	}
	history, err := s.TaskHistory(task.UserID, TaskListOptions{ProjectID: task.ProjectID, MediaResultsOnly: true, Limit: 10}, "")
	if err != nil || len(history.Tasks) != 1 || len(history.Tasks[0].ArchivedOutputs) != 3 {
		t.Fatal("历史未列出全部原图", err)
	}
}

func TestCanvasTaskDeliveryAfterRestart(t *testing.T) {
	for _, count := range []int{1, 3} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			s, db, task := archivedDeliveryFixture(t, count, waitingCanvasNode)
			restarted := &Service{repo: repository.New(db), dataDir: s.dataDir}
			now := task.CompletedAt.Add(time.Minute)
			if due, err := restarted.repo.DueCanvasTaskDeliveries(*task.CompletedAt, 1); err != nil || len(due) != 1 {
				t.Fatalf("归档后必须立即可投递: %v %v", due, err)
			}
			if err := restarted.scanCanvasTaskDeliveries(t.Context(), now); err != nil {
				t.Fatal(err)
			}
			var job model.CanvasTaskDelivery
			if err := db.First(&job, "task_id = ?", task.ID).Error; err != nil || job.State != model.CanvasDeliveryConfirmed || job.Revision != 2 {
				_, _, cause := restarted.deliverCanvasTask(restarted.repo, job)
				t.Fatalf("未确认: %+v, %v / %v", job, err, cause)
			}
			project, err := restarted.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
			if err != nil {
				t.Fatal(err)
			}
			nodes, err := deliveryNodes(project.PayloadJSON)
			if err != nil {
				t.Fatal(err)
			}
			root := nodes["original"]
			if root.Title != "保留标题" || root.Position["x"] != 31 || root.Metadata["prompt"] != "保留提示词" || root.Metadata["assetId"] != generationMediaAssetID(task.ID, 0) || root.Metadata["generationOutputCount"] != float64(count) {
				t.Fatalf("result: %+v", root)
			}
			if count == 1 {
				if len(nodes) != 1 || root.Metadata["currentMediaVersionId"] == nil {
					t.Fatal("未登记单图版本")
				}
			} else {
				if len(nodes) != count+1 || root.Metadata["isBatchRoot"] != true {
					t.Fatal("多图未整组提交")
				}
				for index := range count {
					child := nodes[deliveryChildID(root.ID, task.ID, index)]
					if child.Metadata["assetId"] != generationMediaAssetID(task.ID, index) || child.Metadata["batchRootId"] != root.ID {
						t.Fatal("多图素材序号错误")
					}
				}
			}
			// 模拟画布事务已提交、交付回执尚未更新时进程退出。
			if revision, reason, err := s.deliverCanvasTask(s.repo, job); err != nil || reason != "" || revision != 2 {
				t.Fatalf("重复交付: %d %s %v", revision, reason, err)
			}
			var receipts int64
			if err := db.Model(&model.CanvasMutationReceipt{}).Count(&receipts).Error; err != nil || receipts != 1 {
				t.Fatalf("重复提交: %d %v", receipts, err)
			}
		})
	}
}

func TestCanvasTaskDeliveryQueueIsAtomic(t *testing.T) {
	s, db, task, body := stagedDeliveryFixture(t, "image", 1, waitingCanvasNode)
	if err := db.Exec("CREATE TRIGGER reject_delivery BEFORE INSERT ON canvas_task_deliveries BEGIN SELECT RAISE(ABORT, 'database is locked'); END").Error; err != nil {
		t.Fatal(err)
	}
	var output map[string]any
	if err := json.Unmarshal(body, &output); err != nil {
		t.Fatal(err)
	}
	if err := s.finishTaskMediaRecovery(task, output, nil); err != nil {
		t.Fatal(err)
	}
	stored, err := s.repo.TaskForUser(task.UserID, task.ID)
	if err != nil || stored.Status != model.TaskStatusRunning || stored.ResultJSON != "" || stored.MediaRecoveryJSON == "" || stored.NextPollAt == nil || stored.LeaseOwner != "" {
		t.Fatal("失败后需保留检查点并回滚终态", err)
	}
	var rows int64
	if err := db.Model(&model.Asset{}).Count(&rows).Error; err != nil || rows != 0 {
		t.Fatal("素材登记未回滚", err)
	}
	if err := db.Exec("DROP TRIGGER reject_delivery").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(stored).Update("next_poll_at", time.Now().Add(-time.Second)).Error; err != nil {
		t.Fatal(err)
	}
	claimed, err := s.repo.ClaimNextTask("worker-b", time.Minute)
	if err != nil || claimed == nil {
		t.Fatal("未重新领取登记任务", err)
	}
	if err := s.taskWorker().processClaimedTask(claimed, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.CanvasTaskDelivery{}).Count(&rows).Error; err != nil || rows != 1 {
		t.Fatal("重试应仅有一条交付记录", err)
	}
	if err := db.Model(&model.Resource{}).Count(&rows).Error; err != nil || rows != 1 {
		t.Fatal("重试时不应重复转存原件", err)
	}
}

func TestCanvasTaskDeliveryDirectArchiveWithoutBinding(t *testing.T) {
	s, db, task, body := stagedDeliveryFixture(t, "image", 2, "[]")
	task.InputJSON, task.MediaRecoveryJSON = `{"mode":"image"}`, ""
	if err := db.Model(task).Select("input_json", "media_recovery_json").Updates(task).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	history, err := s.TaskHistory(task.UserID, TaskListOptions{ProjectID: task.ProjectID, MediaResultsOnly: true, Limit: 10}, "")
	if err != nil || len(history.Tasks) != 1 || len(history.Tasks[0].ArchivedOutputs) != 2 {
		t.Fatal("节点未绑定时仍应独立保存所有原图", err)
	}
	var jobs int64
	if err := db.Model(&model.CanvasTaskDelivery{}).Count(&jobs).Error; err != nil || jobs != 0 {
		t.Fatal("没有目标节点时不可自动创建或猜测", err)
	}
}

func TestCanvasTaskDeliveryRecoveredVideoUsesCurrentResult(t *testing.T) {
	for _, stale := range []bool{false, true} {
		t.Run(fmt.Sprint(stale), func(t *testing.T) {
			nodes := strings.Replace(waitingCanvasNode, `"image"`, `"video"`, 1)
			s, db, task, body := stagedDeliveryFixture(t, "video", 1, nodes)
			if stale {
				old := &mediaCheckpoint{Mode: "video", Items: []mediaCheckpointItem{{ResourceID: "obsolete"}}}
				if err := s.saveMediaCheckpoint(task, old, "register"); err != nil {
					t.Fatal(err)
				}
			} else {
				task.MediaRecoveryJSON = ""
			}
			task.Status = model.TaskStatusFailed
			if err := db.Model(task).Select("status", "media_recovery_json").Updates(task).Error; err != nil {
				t.Fatal(err)
			}
			if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
				t.Fatal(err)
			}
			history, err := s.TaskHistory(task.UserID, TaskListOptions{ProjectID: task.ProjectID, MediaResultsOnly: true, Limit: 10}, "")
			if err != nil || len(history.Tasks) != 1 || len(history.Tasks[0].ArchivedOutputs) != 1 ||
				history.Tasks[0].ArchivedOutputs[0].ResourceID != archivedTaskOutputs(*task)[0].ResourceID {
				t.Fatal("转存结果未关联本次原件", err)
			}
		})
	}
}

func TestCanvasTaskDeliveryWithoutBrowser(t *testing.T) {
	for _, tc := range []struct {
		name, kind, input, placeholder string
	}{
		{"text", "text", "", ""},
		{"list", "text", `,"edit":"list"`, `,"listGeneration":{"imageIds":["i"]}`},
		{"audio", "audio", "", ""},
		{"draft", "video", `,"videoDraft":true`, `,"videoDraftStage":"draft_generating","vquality":"480p"`},
		{"region", "image", `,"edit":"region"`, ""},
		{"emotion", "image", `,"edit":"emotion"`, `,"emotionEdit":{"sourceNodeId":"base"}`},
		{"layers", "image", `,"edit":"layer-decomposition","layerDecomposition":true`, `,"layerDecomposition":{"layers":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, db := newMediaRecoveryTestService(t)
			nodeType := tc.kind
			if tc.name == "list" {
				nodeType = "batch-table"
			}
			payload := fmt.Sprintf(`{"id":"canvas","nodes":[{"id":"n","type":%q,"metadata":{"status":"loading","taskClientOperationId":"op","serverDelivery":true%s}}],"connections":[],"chatSessions":[]}`, nodeType, tc.placeholder)
			if err := db.Create(&model.CanvasProject{ID: "canvas", UserID: "owner", Revision: 1, Title: "board", PayloadJSON: payload}).Error; err != nil {
				t.Fatal(err)
			}
			policy, err := s.RuntimePolicy()
			if err != nil {
				t.Fatal(err)
			}
			input := fmt.Sprintf(`{"mode":%q,"metadata":{"nodeId":"n","clientOperationId":"op","serverDelivery":true%s}}`, tc.kind, tc.input)
			task := &model.Task{ID: newID(), ProjectID: "canvas", UserID: "owner", Type: "canvas_" + tc.kind, Status: model.TaskStatusQueued, InputJSON: input, ProviderRequestID: "source"}
			if err := s.createTaskWithinStorageQuota(task, nil, policy); err != nil {
				t.Fatal(err)
			}
			task, err = s.repo.ClaimNextTask("worker", time.Minute)
			if err != nil || task == nil {
				t.Fatal("not accepted", err)
			}
			body := []byte(`{"text":"生成正文"}`)
			if tc.kind != "text" {
				mime, data := "image/png", mediaTestPNG(t)
				if tc.kind == "audio" {
					mime, data = "audio/mpeg", []byte("ID3audio-result")
				} else if tc.kind == "video" {
					mime = "video/mp4"
					data, err = os.ReadFile("testdata/rotation-90.mp4")
					if err != nil {
						t.Fatal(err)
					}
				}
				result := map[string]any{tc.kind: map[string]any{"dataUrl": dataURL(mime, data)}}
				if tc.kind == "image" {
					result = map[string]any{"images": []string{dataURL(mime, data)}}
				}
				ctx := context.WithValue(withProviderAnalytics(t.Context(), s, *task), mediaExecutionTaskKey{}, *task)
				result, err = archiveDirectCanvasMedia(ctx, *task, canvasGenerationInput{Mode: tc.kind}, result)
				if err != nil {
					t.Fatal(err)
				}
				body, err = json.Marshal(result)
				if err != nil {
					t.Fatal(err)
				}
			}
			task, err = s.repo.Task(task.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
				t.Fatal(err)
			}
			other := &Service{repo: repository.New(db), dataDir: s.dataDir}
			if err := other.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
				t.Fatal(err)
			}
			got, err := other.Task(task.UserID, task.ID)
			if err != nil || !got.ServerDelivery {
				t.Fatal("missing delivery", err)
			}
			canvas, err := other.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
			if err != nil {
				t.Fatal(err)
			}
			nodes, err := deliveryNodes(canvas.PayloadJSON)
			m := nodes["n"].Metadata
			if err != nil || m["taskId"] != task.ID || (tc.kind != "text" && len(got.ArchivedOutputs) != 1) {
				t.Fatal("lost output or binding", err, m)
			}
			if tc.name == "emotion" || tc.name == "layers" || tc.name == "list" {
				if m["content"] != nil || got.CanvasDelivery != nil || got.ResultJSON == "" {
					t.Fatal("raw output overwrote composite", m)
				}
				return
			}
			if got.CanvasDelivery == nil || got.CanvasDelivery.State != model.CanvasDeliveryConfirmed || m["status"] != "success" || m["assetId"] != generationMediaAssetID(task.ID, 0) {
				t.Fatal("not delivered", got.CanvasDelivery, m)
			}
			if tc.kind == "text" && m["content"] != "生成正文" || tc.name == "draft" && (m["videoDraftStage"] != "draft_ready" || m["videoDraftSourceTaskId"] != task.ID) {
				t.Fatal("lost text or draft", m)
			}
		})
	}
}

func TestCanvasTaskDeliveryDraftUpgradeAfterRestart(t *testing.T) {
	nodes := fmt.Sprintf(`[{"id":"original","type":"video","title":"样片","metadata":{
		"serverDelivery":true,"taskClientOperationId":"upgrade","status":"loading","videoDraftStage":"final_generating",
		"videoDraftSourceTaskId":"draft","videoDraftResolution":"480p","storageKey":"resource:draft","assetId":"%[1]s",
		"currentMediaVersionId":"v1","mediaVersions":[{"id":"v1","number":1,"media":{"storageKey":"resource:draft","assetId":"%[1]s"}}]
	}}]`, generationMediaAssetID("draft", 0))
	s, db, task, body := stagedDeliveryFixture(t, "video", 1, nodes)
	if err := db.Create(&model.Resource{ID: "draft", UserID: task.UserID, Kind: "video", Provider: "local", ObjectKey: "draft.mp4", MimeType: "video/mp4", Status: model.ResourceStatusReady}).Error; err != nil {
		t.Fatal(err)
	}
	draft := model.Task{ID: "draft", UserID: task.UserID, Type: "canvas_video", ProjectID: task.ProjectID}
	if err := s.registerMediaItems(draft, "video", []mediaCheckpointItem{{ResourceID: "draft"}}); err != nil {
		t.Fatal(err)
	}
	task.InputJSON = `{"mode":"video","metadata":{"nodeId":"original","source":"canvas_video","serverDelivery":true,"clientOperationId":"upgrade","videoDraftSourceTaskId":"draft"}}`
	if err := db.Model(task).Update("input_json", task.InputJSON).Error; err != nil {
		t.Fatal(err)
	}
	policy, err := s.RuntimePolicy()
	if err != nil {
		t.Fatal(err)
	}
	bind := func(source string) error {
		m := canvasSubmissionFromInput(task.InputJSON)
		m.VideoDraftSource = source
		return s.repo.Transaction(func(tx *repository.Repository) error {
			return s.bindCanvasSubmission(tx, task, m, policy)
		})
	}
	if err := bind("stale"); err == nil {
		t.Fatal("accepted another draft")
	}
	if err := bind("draft"); err != nil {
		t.Fatal(err)
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	restarted := &Service{repo: repository.New(db), dataDir: s.dataDir}
	if err := restarted.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	canvas, err := restarted.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	got, err := deliveryNodes(canvas.PayloadJSON)
	meta := got["original"].Metadata
	versions, _ := meta["mediaVersions"].([]any)
	if err != nil || meta["videoDraftStage"] != "final_ready" || meta["videoDraftSourceTaskId"] != nil || meta["videoDraftResolution"] != nil ||
		meta["storageKey"] != "resource:"+archivedTaskOutputs(*task)[0].ResourceID || len(versions) != 2 || !strings.Contains(canvas.PayloadJSON, "resource:draft") {
		t.Fatal("成片未交付或样片版本丢失", err, meta)
	}
}

func TestCanvasTaskDeliveryVideoRetryAfterWriteFailure(t *testing.T) {
	nodes := strings.Replace(waitingCanvasNode, `"type":"image"`, `"type":"video"`, 1)
	s, db, task, body := stagedDeliveryFixture(t, "video", 1, nodes)
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	if err := db.Exec("CREATE TRIGGER reject_write BEFORE UPDATE ON canvas_projects BEGIN SELECT RAISE(ABORT, 'write unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	now := task.CompletedAt.Add(time.Minute)
	if err := s.scanCanvasTaskDeliveries(t.Context(), now); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryPending || job.Reason != "canvas_write" || !job.NextAttemptAt.After(now) {
		t.Fatal("写入失败须延后重试", job, err)
	}
	stored, err := s.repo.TaskForUser(task.UserID, task.ID)
	if err != nil || stored.Status != model.TaskStatusSucceeded || stored.ResultJSON != task.ResultJSON {
		t.Fatal("画布故障不得影响已归档视频", err)
	}
	if err := db.Exec("DROP TRIGGER reject_write").Error; err != nil {
		t.Fatal(err)
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), job.NextAttemptAt); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed || job.Attempts != 2 || job.Revision != 2 {
		t.Fatal("重试未确认", job, err)
	}
}

func TestCanvasTaskDeliveryPartialBatch(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 3, waitingCanvasNode)
	if err := db.Model(&model.Asset{}).Where("id = ?", generationMediaAssetID(task.ID, 1)).Update("status", model.AssetVersionStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryUnavailable || job.Reason != "output_unavailable" {
		t.Fatal("缺图不能确认整组", job, err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil || project.Revision != 1 {
		t.Fatal("不可部分写入", err)
	}
}

func TestCanvasTaskDeliverySeparateImageTasks(t *testing.T) {
	nodes := `[{"id":"group","type":"image","metadata":{"isBatchRoot":true,"batchChildIds":["other","original"],"primaryImageId":"other"}},
		{"id":"other","type":"image","metadata":{"batchRootId":"group","status":"loading","taskId":"other-task"}},
		{"id":"original","type":"image","metadata":{"batchRootId":"group","status":"error","taskStatus":"running","taskId":"$task"}}]`
	s, db, task := archivedDeliveryFixture(t, 1, nodes)
	if err := s.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed {
		t.Fatal("中断的独立子任务未恢复", job, err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := deliveryNodes(project.PayloadJSON)
	if err != nil || saved["original"].Metadata["status"] != "success" || saved["original"].Metadata["mediaVersions"] != nil ||
		saved["group"].Metadata["primaryImageId"] != "other" || saved["other"].Metadata["taskId"] != "other-task" {
		t.Fatal("仅应写回原任务的子节点", err)
	}
}

func TestCanvasTaskDeliveryMissingAndChangedNodes(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, "[]")
	now := task.CompletedAt.Add(time.Minute)
	for i := range 5 {
		if err := s.scanCanvasTaskDeliveries(t.Context(), now.Add(time.Duration(i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job, "task_id = ?", task.ID).Error; err != nil || job.State != model.CanvasDeliveryRecoverable || job.Attempts != 5 {
		t.Fatalf("未保留待找回状态: %+v %v", job, err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil || project.Revision != 1 {
		t.Fatal("不应创建缺失的节点")
	}
	original, err := s.repo.TaskForUser(task.UserID, task.ID)
	if err != nil || original.Status != model.TaskStatusSucceeded || original.ResultJSON != task.ResultJSON {
		t.Fatal("交付失败不能重跑生成或清空归档")
	}
	outputs, err := canvasDeliveryOutputs(s.repo, *task)
	if err != nil || len(outputs) != 1 {
		t.Fatal("应保留原始文件", err)
	}
	for _, metadata := range []string{
		`{"taskId":"newer","status":"loading"}`,
		`{"taskId":"$task","status":"success","storageKey":"resource:other"}`,
		`{"taskId":"$task","status":"loading","storageKey":"resource:unversioned"}`,
		`{"taskId":"$task","status":"loading","imageLayerGroup":{}}`,
		`{"taskId":"$task","status":"loading","layerDecomposition":true}`,
		`{"taskId":"$task","status":"loading","batchSourceNodeId":"sheet","batchRowId":"row"}`,
		`{"taskId":"$task","status":"loading","batchRootId":"gone"}`,
		`{"taskId":"$task","status":"error","taskStatus":"running","taskStage":"submission_unknown"}`,
	} {
		project.PayloadJSON = `{"nodes":[{"id":"original","type":"image","metadata":` + strings.ReplaceAll(metadata, "$task", task.ID) + `}]}`
		if ops, reason, err := canvasDeliveryOperations(*project, "original", *task, outputs); err != nil || len(ops) != 0 || reason == "" {
			t.Fatalf("不应覆盖已有内容: %s %v", metadata, err)
		}
	}
	job.UserID = "other"
	if _, reason, err := s.deliverCanvasTask(s.repo, job); err != nil || reason != "task_missing" {
		t.Fatal("拒绝跨账号交付", reason, err)
	}
}

func TestCanvasTaskDeliveryRespectsReadOnly(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	s.storeStorageStatus(task.UserID, AccountFileStorageUsage{ReadOnly: true})
	if err := s.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	var job model.CanvasTaskDelivery
	if err := db.First(&job).Error; err != nil || job.Reason != "storage_access" || job.State == model.CanvasDeliveryConfirmed {
		t.Fatal("只读账号不可确认写回", job, err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil || project.Revision != 1 {
		t.Fatal("后台不可绕过只读限制", err)
	}
}

func TestCanvasTaskDeliveryConcurrentEdit(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	jobs, err := s.repo.DueCanvasTaskDeliveries(task.CompletedAt.Add(time.Minute), 1)
	if err != nil || len(jobs) != 1 {
		t.Fatal(err)
	}
	now := task.CompletedAt.Add(time.Minute)
	job, other := jobs[0], jobs[0]
	if claimed, err := s.repo.ClaimCanvasTaskDelivery(&job, now, now.Add(time.Minute)); err != nil || !claimed {
		t.Fatal("未领取", err)
	}
	if claimed, err := s.repo.ClaimCanvasTaskDelivery(&other, now, now.Add(time.Minute)); err != nil || claimed {
		t.Fatal("重复领取", err)
	}
	project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	outputs, err := canvasDeliveryOutputs(s.repo, *task)
	if err != nil || len(outputs) == 0 {
		t.Fatal(err)
	}
	ops, reason, err := canvasDeliveryOperations(*project, job.NodeID, *task, outputs)
	if err != nil || reason != "" {
		t.Fatal(reason, err)
	}
	changed := strings.ReplaceAll(project.PayloadJSON, task.ID, "new-task")
	if err := db.Model(project).Updates(map[string]any{"payload_json": changed, "revision": 2}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.ApplyUserCanvasOperations(job.UserID, job.CanvasID, CanvasOperationsRequest{Operations: ops, MutationID: "late"}); err == nil {
		t.Fatal("同节点换任务后迟到更新不能通过")
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), now.Add(2*time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&other, "task_id = ?", task.ID).Error; err != nil || other.Reason != "binding_changed" || other.State != model.CanvasDeliveryRecoverable {
		t.Fatal("租约过期后应重新核对绑定", other, err)
	}
}
