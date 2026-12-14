package app

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestCanvasSubmissionTextAdmission(t *testing.T) {
	s, db := newTeamGenerationTestService(t)
	project := model.CanvasProject{ID: "canvas", UserID: "user", Title: "board", Revision: 1, PayloadJSON: `{"id":"canvas","nodes":[{"id":"n","type":"text","metadata":{"status":"loading","taskClientOperationId":"op","serverDelivery":true}}],"title":"board","connections":[],"chatSessions":[]}`}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	req := creationTextRequest()
	req.Operation, req.ProjectID = "text", project.ID
	req.Input["metadata"] = map[string]any{"nodeId": "n", "serverDelivery": true, "clientOperationId": "op"}
	task, err := s.CreateTask(project.UserID, req)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := s.repo.CanvasProjectForUser(project.UserID, project.ID)
	if err != nil || task.ID == "" || !strings.Contains(saved.PayloadJSON, `"taskId":"`+task.ID+`"`) {
		t.Fatalf("文本任务未绑定到画布: %v", err)
	}
}

func TestCanvasSubmissionNoClientWriteAfterAcceptance(t *testing.T) {
	s, db := newTeamGenerationTestService(t)
	nodes := strings.ReplaceAll(waitingCanvasNode, `"taskId":"$task"`, `"taskClientOperationId":"op","serverDelivery":true`)
	project := model.CanvasProject{ID: "canvas", UserID: "user", Title: "board", Revision: 1, PayloadJSON: `{"id":"canvas","nodes":` + nodes + `,"title":"board","connections":[],"chatSessions":[]}`}
	profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceOpenAIImage), "gpt-image-1")
	for _, row := range []any{
		&project,
		&model.ChannelModel{ID: "image-model", ChannelID: "channel", ModelKey: "gpt-image-1", Capability: "image", Protocol: model.ChannelInterfaceOpenAIImage, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: "fixed_request", PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "image-price", ChannelModelID: "image-model", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: "fixed_request", UnitPriceMicrocredits: 100_000, PriceConfigured: true, Enabled: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	metadata := map[string]any{"nodeId": "original", "serverDelivery": true, "clientOperationId": "other"}
	req := CreateTaskRequest{ProjectID: project.ID, Type: "canvas_image", Operation: "image", Prompt: "test", Input: map[string]any{
		"mode": "image", "metadata": metadata, "config": map[string]any{"channelId": "channel", "model": "gpt-image-1", "size": "1024x1024", "count": "1"},
	}}
	if _, err := s.CreateTask(project.UserID, req); err == nil {
		t.Fatal("旧请求覆盖了新的生成操作")
	}
	metadata["clientOperationId"] = "op"
	if err := db.Exec("CREATE TRIGGER reject_task BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'reject task'); END").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateTask(project.UserID, req); err == nil || !strings.Contains(err.Error(), "reject task") {
		t.Fatalf("接单事务未到达入队步骤: %v", err)
	}
	rollback, err := s.repo.CanvasProjectForUser(project.UserID, project.ID)
	if err != nil || rollback.Revision != 1 || strings.Contains(rollback.PayloadJSON, `"taskId"`) {
		t.Fatal("拒绝入队后节点未回滚", err)
	}
	balance, err := s.repo.CreditAccount(project.UserID)
	if err != nil || balance.ReservedMicrocredits != 0 {
		t.Fatal("入队失败后积分仍冻结", err)
	}
	if err := db.Exec("DROP TRIGGER reject_task").Error; err != nil {
		t.Fatal(err)
	}
	accepted, err := s.CreateTask(project.UserID, req)
	if err != nil || accepted.ClientOperationID != "op" || !accepted.ServerDelivery {
		t.Fatal("创建任务失败", err)
	}
	duplicate, err := s.CreateTask(project.UserID, req)
	if err != nil || duplicate.ID != accepted.ID {
		t.Fatal("丢失响应后的重放未复用原任务", err)
	}
	req.Prompt = "different"
	if _, err := s.CreateTask(project.UserID, req); err == nil {
		t.Fatal("操作 ID 被用于其他参数")
	}
	var orders int64
	if err := db.Model(&model.BillingOrder{}).Where("task_id = ?", accepted.ID).Count(&orders).Error; err != nil || orders != 1 {
		t.Fatal("订单数", orders, err)
	}
	// 接单后不再执行浏览器操作。供应商输出由本地字节替代，走真实暂存、归档、交付及详情读取。
	task, err := s.repo.ClaimNextTask("worker", time.Minute)
	if err != nil || task == nil || task.ID != accepted.ID {
		t.Fatal("未收到已接单任务", err)
	}
	name, err := s.stageInlineMedia(mediaTestPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := &mediaCheckpoint{Mode: "image", StartedAt: time.Now(), Items: []mediaCheckpointItem{{MIMEType: "image/png", TempName: name}}}
	if err = s.saveMediaCheckpoint(task, checkpoint, "local_save"); err != nil {
		t.Fatal(err)
	}
	result, err := s.materializeTaskMedia(t.Context(), task, providerConfig{}, checkpoint)
	if err != nil {
		t.Fatal(err)
	}
	body, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	pending, err := s.Task(project.UserID, task.ID)
	if err != nil || pending.CanvasDelivery == nil || pending.CanvasDelivery.State != model.CanvasDeliveryPending || len(pending.ArchivedOutputs) != 1 {
		t.Fatal("等待交付期间应能取回原图", err)
	}
	restarted := &Service{repo: repository.New(db), dataDir: s.dataDir}
	if err = restarted.scanCanvasTaskDeliveries(t.Context(), *task.CompletedAt); err != nil {
		t.Fatal(err)
	}
	detail, err := restarted.Task(project.UserID, task.ID)
	if err != nil || detail.CanvasDelivery == nil || detail.CanvasDelivery.State != model.CanvasDeliveryConfirmed || detail.CanvasDelivery.Revision != 3 {
		t.Fatal("重启后未确认画布交付", err)
	}
	if _, err := restarted.Task("worker", task.ID); err == nil {
		t.Fatal("跨账号读取任务原件")
	}
}

func TestCanvasSubmissionChildUpdatesRootWithoutOverwritingSelection(t *testing.T) {
	for _, primary := range []string{"", "other"} {
		t.Run("primary-"+primary, func(t *testing.T) {
			// 第一张图可能先于另一子任务结束，已经手选的主图则保留。
			nodes := `[{"id":"group","type":"image","metadata":{"isBatchRoot":true,"batchChildIds":["original","other"],"primaryImageId":"` + primary + `"}},
			{"id":"other","type":"image","metadata":{"batchRootId":"group","status":"success","content":"https://example.invalid/other"}},
			{"id":"original","type":"image","metadata":{"batchRootId":"group","taskId":"$task","taskClientOperationId":"op","serverDelivery":true,"status":"loading"}}]`
			s, db, task, body := stagedDeliveryFixture(t, "image", 1, nodes)
			task.InputJSON = `{"mode":"image","metadata":{"nodeId":"original","clientOperationId":"op","serverDelivery":true}}`
			if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
				t.Fatal(err)
			}
			if err := s.scanCanvasTaskDeliveries(t.Context(), *task.CompletedAt); err != nil {
				t.Fatal(err)
			}
			var job model.CanvasTaskDelivery
			if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed {
				t.Fatal("未交付子图", job, err)
			}
			project, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
			if err != nil {
				t.Fatal(err)
			}
			saved, err := deliveryNodes(project.PayloadJSON)
			if err != nil {
				t.Fatal(err)
			}
			expected := primary
			if expected == "" {
				expected = "original"
			}
			root := saved["group"].Metadata
			if root["primaryImageId"] != expected || root["status"] != "success" || root["content"] != saved[expected].Metadata["content"] {
				t.Fatal("父节点没有保留有效主图")
			}
		})
	}
}

func TestCanvasSubmissionRetryAndRemoval(t *testing.T) {
	s, db, task := archivedDeliveryFixture(t, 1, waitingCanvasNode)
	now := *task.CompletedAt
	s.storeStorageStatus(task.UserID, AccountFileStorageUsage{ReadOnly: true})
	var job model.CanvasTaskDelivery
	for i := range 7 {
		if err := s.scanCanvasTaskDeliveries(t.Context(), now); err != nil {
			t.Fatal(err)
		}
		if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryPending || job.Attempts != i+1 || !job.NextAttemptAt.After(now) {
			t.Fatal("短暂故障不应终止交付", job, err)
		}
		now = job.NextAttemptAt
	}
	s.storeStorageStatus(task.UserID, AccountFileStorageUsage{})
	if err := s.scanCanvasTaskDeliveries(t.Context(), now); err != nil {
		t.Fatal(err)
	}
	if err := db.First(&job).Error; err != nil || job.State != model.CanvasDeliveryConfirmed {
		t.Fatal("故障解除后未投递", job, err)
	}
	task.InputJSON = `{"metadata":{"nodeId":"original","serverDelivery":true,"clientOperationId":"op"}}`
	task.SubmissionHash = "submitted"
	outputs, err := canvasDeliveryOutputs(s.repo, *task)
	if err != nil || len(outputs) != 1 {
		t.Fatal(err)
	}
	for _, payload := range []string{`{"nodes":[]}`, `{"nodes":[{"id":"original","type":"image","metadata":{"status":"loading","taskId":"` + task.ID + `","taskClientOperationId":"newer"}}]}`} {
		ops, reason, err := canvasDeliveryOperations(model.CanvasProject{PayloadJSON: payload}, "original", *task, outputs)
		if err != nil || reason != "binding_changed" || len(ops) != 0 {
			t.Fatal("已删除或已换代的节点不可回填", reason, err)
		}
	}
	if err := db.Where("id = ?", task.ProjectID).Delete(&model.CanvasProject{}).Error; err != nil {
		t.Fatal(err)
	}
	if id, err := s.mediaTaskProject(task); err != nil || id != "" {
		t.Fatal("已接单任务仍应在原空间独立归档", id, err)
	}
}
