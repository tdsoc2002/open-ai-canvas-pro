package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
)

func newTeamGenerationTestService(t *testing.T) (*Service, *gorm.DB) {
	t.Helper()
	allowLoopbackProviderTest(t)
	svc, db, _, _ := creationTestService(t)
	if err := db.AutoMigrate(&model.OfficialAsset{}, &model.OfficialAssetImport{}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("REDIS_URL", "")
	coordinator, err := platform.NewCoordinator("sqlite")
	if err != nil {
		t.Fatal(err)
	}
	svc.coordinator = coordinator
	svc.activeCancels = make(map[string]context.CancelFunc)
	svc.platform = platform.New(svc.repo, coordinator, platformHost{svc: svc})
	if err := svc.EnsureDefaultUserGroup(); err != nil {
		t.Fatal(err)
	}
	for _, item := range []any{
		&model.User{ID: "worker", Username: "worker", Role: model.UserRoleUser, Status: model.UserStatusActive, UserGroup: "worker"},
		&model.UserGroup{ID: "worker-group", Code: "worker", Name: "成员分组", RatioBasisPoints: 5000, AllChannels: true, PointsPerUSD: 7 * CreditScale, PointsPerCNY: CreditScale, ModelOverridesJSON: "[]"},
		&model.CreditAccount{UserID: "worker", AvailableMicrocredits: 1234},
		&model.Team{ID: "team", Name: "文本团队", OwnerUserID: "user", Status: model.TeamActive},
		&model.TeamMembership{ID: "owner-member", TeamID: "team", UserID: "user", Role: model.TeamOwner, Status: model.TeamActive},
		&model.TeamMembership{ID: "worker-member", TeamID: "team", UserID: "worker", Role: model.TeamMember, Status: model.TeamActive},
	} {
		if err := db.Create(item).Error; err != nil {
			t.Fatal(err)
		}
	}
	svc.invalidateUserGroups()
	if _, err := svc.UpdateFeatureAvailability(&model.User{ID: "admin", Role: model.UserRoleAdmin}, FeatureAvailability{TeamsEnabled: true, CreditsEnabled: true, TaskCenterEnabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.OpenTeamWallets("team", "owner-member", true); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.OpenTeamWallets("team", "worker-member", false); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.repo.TransferTeamCredits("user", "team", "", "fund", 2_000_000, "fund"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.repo.TransferTeamCredits("user", "team", "worker-member", "allocate", 2_000_000, "allocate"); err != nil {
		t.Fatal(err)
	}
	return svc, db
}

func TestTeamWorkspaceTaskQuoteExecutionAndReplay(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"镜头一。"}}],"usage":{"prompt_tokens":4,"completion_tokens":3}}`))
	}))
	defer upstream.Close()
	key, err := svc.encryptSettingSecret(newID())
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{"base_url": upstream.URL, "api_key": key}).Error; err != nil {
		t.Fatal(err)
	}
	req := creationTextRequest()
	req.Operation = "text"
	req.Input["textOptions"] = map[string]any{"stream": false}
	req.IdempotencyKey = "message-one"
	quote, err := svc.TeamWorkspaceTask("worker", "team", req, true)
	if err != nil {
		t.Fatal(err)
	}
	cap := quote.(map[string]int64)["maxChargeMicrocredits"]
	// 公用夹具的模型单价为 100_000 微积分，成员按 50% 报价。
	if cap != 50_000 {
		t.Fatalf("actor price = %d, want 50000", cap)
	}
	if _, err := svc.TeamWorkspaceTask("worker", "team", req, false); err == nil {
		t.Fatal("missing confirmation accepted")
	}
	lower := cap - 1
	req.MaxChargeMicrocredits = &lower
	if _, err := svc.TeamWorkspaceTask("worker", "team", req, false); err == nil {
		t.Fatal("insufficient cap accepted")
	}
	req.MaxChargeMicrocredits = &cap
	result, err := svc.TeamWorkspaceTask("worker", "team", req, false)
	if err != nil {
		t.Fatal(err)
	}
	task := result.(*model.Task)
	claimed, err := svc.repo.ClaimNextTask("worker-1", time.Minute)
	if err != nil || claimed == nil || claimed.ID != task.ID {
		t.Fatal("team task not queued", err)
	}
	if err := svc.taskWorker().processClaimedTask(claimed, nil); err != nil {
		t.Fatal(err)
	}
	saved, err := svc.repo.TaskForUser(model.TeamContentKey("team"), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	var bound struct {
		AssetID string `json:"assetId"`
	}
	if err := json.Unmarshal([]byte(saved.ResultJSON), &bound); err != nil || bound.AssetID != generationMediaAssetID(task.ID, 0) {
		t.Fatal("missing task result binding", err)
	}
	output, err := svc.repo.AssetForUser(model.TeamContentKey("team"), bound.AssetID)
	if err != nil || !strings.Contains(output.PayloadJSON, "镜头一。") {
		t.Fatal("missing workspace output", err)
	}
	order, err := svc.repo.BillingOrder(task.BillingOrderID)
	if err != nil || order.Status != model.BillingStatusSettled || order.UserID != "worker" || order.BillingAccountID != model.TeamMemberCreditAccountID("worker-member") {
		t.Fatalf("order: %+v, %v", order, err)
	}
	if !order.RoundChargeToCent || order.ActualAmountMicrocredits != cap {
		t.Fatalf("settled charge = %d, round to cent = %t, want %d and true", order.ActualAmountMicrocredits, order.RoundChargeToCent, cap)
	}
	personal, err := svc.repo.CreditAccount("worker")
	if err != nil || personal.AvailableMicrocredits != 1234 || personal.ReservedMicrocredits != 0 {
		t.Fatal("personal balance changed", err)
	}
	account, err := svc.repo.CreditAccountByID(order.BillingAccountID)
	if err != nil || account.AvailableMicrocredits != 1_950_000 || account.ReservedMicrocredits != 0 {
		t.Fatal("wrong team balance", err)
	}
	replayed, err := svc.TeamWorkspaceTask("worker", "team", req, false)
	if err != nil || replayed.(*model.Task).ID != task.ID || calls.Load() != 1 {
		t.Fatal("duplicate submission", err)
	}
	req.Prompt = "different"
	if _, err := svc.TeamWorkspaceTask("worker", "team", req, false); err == nil {
		t.Fatal("idempotent request changed")
	}
}

func TestTeamCanvasSubmissionAndCancellation(t *testing.T) {
	for _, kind := range []string{"text", "list", "audio"} {
		t.Run(kind, func(t *testing.T) {
			svc, db := newTeamGenerationTestService(t)
			owner := model.TeamContentKey("team")
			req := creationTextRequest()
			req.ProjectID, req.Operation, req.IdempotencyKey = "canvas", "text", "operation"
			meta := map[string]any{"nodeId": "node", "clientOperationId": "operation", "serverDelivery": true}
			req.Input["metadata"] = meta
			nodeType := kind
			if kind == "list" {
				nodeType, meta["edit"] = "batch-table", "list"
			}
			if kind == "audio" {
				req.Type, req.Operation, req.Model = "canvas_audio", "audio", "tts-1"
				req.Input["mode"] = "audio"
				req.Input["config"] = map[string]any{"channelId": "channel", "model": req.Model, "audioMode": "tts", "audioVoice": "alloy", "audioFormat": "mp3"}
				profile := DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceOpenAIAudio), req.Model)
				if err := db.Model(&model.ChannelModel{}).Where("id = ?", "cm").Updates(map[string]any{
					"model_key": req.Model, "capability": "audio", "protocol": model.ChannelInterfaceOpenAIAudio, "capability_config_json": mustEncodeModelCapabilityConfig(t, profile),
				}).Error; err != nil {
					t.Fatal(err)
				}
			}
			payload := fmt.Sprintf(`{"id":"canvas","nodes":[{"id":"node","type":%q,"metadata":{"status":"loading","serverDelivery":true,"taskClientOperationId":"operation"}}],"connections":[],"chatSessions":[]}`, nodeType)
			if err := db.Create(&model.CanvasProject{ID: req.ProjectID, UserID: owner, Title: "board", Revision: 1, PayloadJSON: payload}).Error; err != nil {
				t.Fatal(err)
			}
			quote, err := svc.TeamWorkspaceTask("worker", "team", req, true)
			if err != nil {
				t.Fatal(err)
			}
			charge := quote.(map[string]int64)["maxChargeMicrocredits"]
			req.MaxChargeMicrocredits = &charge
			result, err := svc.TeamWorkspaceTask("worker", "team", req, false)
			if err != nil {
				t.Fatal(err)
			}
			task := result.(*model.Task)
			if !task.ServerDelivery || task.UserID != owner || !task.CanCancel {
				t.Fatal("团队任务未正确绑定画布或提交人")
			}
			for _, actor := range []string{"worker", "user"} {
				_, member, err := svc.WorkspaceContent(actor, "team")
				if err != nil {
					t.Fatal(err)
				}
				active, err := svc.CanvasActiveTasks(owner, req.ProjectID, member)
				if err != nil || len(active.Tasks) != 1 || active.Tasks[0].CanCancel != (actor == "worker") {
					t.Fatalf("%s 取消权限错误: %+v %v", actor, active, err)
				}
				detail, err := svc.WorkspaceTask(owner, task.ID, member)
				if err != nil || detail.CanCancel != (actor == "worker") {
					t.Fatalf("%s 任务详情取消权限错误: %v", actor, err)
				}
			}
			if _, err := svc.CancelWorkspaceTask(t.Context(), "user", "team", task.ID); err == nil {
				t.Fatal("其他成员可以取消任务")
			}
			cancelled, err := svc.CancelWorkspaceTask(t.Context(), "worker", "team", task.ID)
			if err != nil || cancelled.Status != model.TaskStatusCancelled || cancelled.CancellationActorID != "worker" {
				t.Fatal("提交成员取消失败", err)
			}
			account, err := svc.repo.CreditAccountByID(model.TeamMemberCreditAccountID("worker-member"))
			if err != nil || account.AvailableMicrocredits != 2_000_000 || account.ReservedMicrocredits != 0 {
				t.Fatal("未退还成员的预扣额度", err)
			}
		})
	}
}

func TestTeamVideoSourceOperations(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	owner := model.TeamContentKey("team")
	id := newID()
	if err := db.Create(&model.Resource{ID: id, UserID: owner, Kind: "video", MimeType: "video/mp4", Status: model.ResourceStatusReady}).Error; err != nil {
		t.Fatal(err)
	}
	for _, operation := range []string{"inpaint", "extend"} {
		req := CreateTaskRequest{Type: "canvas_video", Operation: operation, Input: map[string]any{
			"config":          map[string]any{"channelId": "channel"},
			"referenceVideos": []any{map[string]any{"id": "source-node", "storageKey": "resource:" + id}},
		}}
		if !teamGenerationOperation("video", req.Type, operation) {
			t.Fatal(operation)
		}
		input, err := svc.teamGenerationInput(owner, "video", req)
		if err != nil {
			t.Fatal(err)
		}
		data, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		var generation canvasGenerationInput
		if err := json.Unmarshal(data, &generation); err != nil {
			t.Fatal(err)
		}
		if generation.videoOperation() != operation || len(generation.ReferenceVideos) != 1 || generation.ReferenceVideos[0].ID != "source-node" {
			t.Fatalf("视频操作或节点引用丢失: %+v", generation)
		}
		generation.Config.CapabilityConfig = &ModelCapabilityConfig{Video: &VideoCapabilityConfig{Operations: []string{"text_to_video"}}}
		if err := validateResolvedVideoCapability(&generation, true); err == nil {
			t.Fatal("模型未声明视频操作仍允许提交")
		}
		if _, err := svc.teamGenerationInput(model.TeamContentKey("other"), "video", req); err == nil {
			t.Fatal("跨团队视频引用未被拒绝")
		}
	}
}

func TestTeamTextReferencesAreWorkspaceScoped(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	owner := model.TeamContentKey("team")
	req := creationTextRequest()
	for _, item := range []struct{ kind, mime, field string }{
		{"image", "image/png", "referenceImages"}, {"video", "video/mp4", "referenceVideos"},
	} {
		for _, scope := range []string{owner, "worker", model.TeamContentKey("other")} {
			id := newID()
			if err := db.Create(&model.Resource{ID: id, UserID: scope, Kind: item.kind, MimeType: item.mime, Status: model.ResourceStatusReady}).Error; err != nil {
				t.Fatal(err)
			}
			req.Input[item.field] = []any{map[string]any{"storageKey": "resource:" + id}}
			input, err := svc.teamGenerationInput(owner, "text", req)
			if scope == owner && (err != nil || input[item.field] == nil) || scope != owner && err == nil {
				t.Fatalf("%s 资源归属校验错误: %s %v", item.kind, scope, err)
			}
		}
		delete(req.Input, item.field)
	}
}

func TestTeamOfficialReferencesRequirePublishedResources(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	owner := model.TeamContentKey("team")
	for _, row := range []any{
		&model.Resource{ID: "shared-image", UserID: "worker", Kind: "image", MimeType: "image/png", Status: model.ResourceStatusReady},
		&model.OfficialAsset{ID: "shared-card", ResourceID: "shared-image", MediaType: model.OfficialAssetMediaTypeEntity, Status: model.OfficialAssetStatusPublished,
			CharacterSnapshotJSON: `{"versionId":"v1","definition":{"role":"主角"},"representations":[{"role":"primary","mediaType":"image","resourceId":"shared-image"}]}`},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	input := map[string]any{"storageKey": "resource:shared-image", "officialAssetId": "shared-card"}
	if _, err := svc.teamGenerationReference(owner, "image", input); err != nil {
		t.Fatal(err)
	}
	meta := map[string]any{"workflowKind": "character", "officialAssetId": "shared-card", "characterVersionId": "v1"}
	node := map[string]any{"type": "text", "id": "n", "metadata": meta}
	ref, field, err := cloudAgentMediaReference(svc.repo, owner, "", node, "image")
	if err != nil || field != "referenceImages" || ref["storageKey"] != input["storageKey"] {
		t.Fatalf("官方角色引用失败 %v %v", ref, err)
	}
	meta["characterVersionId"] = "old-version"
	if _, _, err := cloudAgentMediaReference(svc.repo, owner, "", node, "image"); err == nil {
		t.Fatal("不能使用不匹配的官方角色版本")
	}
	if err := db.Model(&model.OfficialAsset{}).Where("id = ?", "shared-card").Update("status", model.OfficialAssetStatusUnpublished).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.teamGenerationReference(owner, "image", input); err == nil {
		t.Fatal("不能仅凭官方素材标识引用成员个人资源")
	}
}

func TestTeamWorkspaceMediaUsesTeamAllowanceAndStorage(t *testing.T) {
	for _, example := range []struct {
		mode, operation, billingMode string
		protocol                     model.ChannelInterfaceType
		charge                       int64
		canvas                       bool
	}{
		{"image", "image", "fixed_request", model.ChannelInterfaceOpenAIImage, 50_000, false},
		{"video", "text_to_video", "per_second", model.ChannelInterfaceVolcengineArkVideo, 250_000, false},
		{"image", "image", "fixed_request", model.ChannelInterfaceOpenAIImage, 50_000, true},
		{"video", "text_to_video", "per_second", model.ChannelInterfaceVolcengineArkVideo, 250_000, true},
	} {
		name := example.mode
		if example.canvas {
			name += "-canvas"
		}
		t.Run(name, func(t *testing.T) {
			svc, db := newTeamGenerationTestService(t)
			owner := model.TeamContentKey("team")
			picture := base64.StdEncoding.EncodeToString(mediaTestPNG(t))
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, picture)
			}))
			defer upstream.Close()
			key, err := svc.encryptSettingSecret(newID())
			if err != nil {
				t.Fatal(err)
			}
			if err := db.Model(&model.ModelChannel{}).Where("id = ?", "channel").Updates(map[string]any{"base_url": upstream.URL, "api_key": key}).Error; err != nil {
				t.Fatal(err)
			}
			modelKey := example.mode + "-test"
			if example.mode == "image" {
				modelKey = "gpt-image-1"
			}
			profile := DefaultModelCapabilityConfigForModel(string(example.protocol), modelKey)
			for _, row := range []any{
				&model.ChannelModel{ID: "media-model", ChannelID: "channel", ModelKey: modelKey, Capability: example.mode, Protocol: example.protocol, CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, profile), BillingMode: example.billingMode, PriceConfigured: true, Enabled: true},
				&model.ChannelModelPriceTier{ID: "media-tier", ChannelModelID: "media-model", SelectorKey: "{}", SelectorJSON: "{}", BillingMode: example.billingMode, UnitPriceMicrocredits: 100_000, PriceConfigured: true, Enabled: true},
				&model.Resource{ID: "personal-ref", UserID: "worker", Kind: "image", Provider: "local", Status: model.ResourceStatusReady, MimeType: "image/png"},
				&model.Resource{ID: "team-ref", UserID: owner, Kind: "image", Provider: "local", Status: model.ResourceStatusReady, MimeType: "image/png", Width: 1024, Height: 1024, Size: 128},
			} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			config := map[string]any{"channelId": "channel", "model": modelKey, "size": "1024x1024", "count": "1"}
			if example.mode == "video" {
				config["size"], config["videoSeconds"], config["vquality"] = "16:9", "5", "720"
			}
			req := CreateTaskRequest{
				Type: "canvas_" + example.mode, Operation: example.operation, Prompt: "团队作品", IdempotencyKey: "media-test",
				Input: map[string]any{"mode": example.mode, "config": config, "metadata": map[string]any{"source": "create-page", "messageId": "message", "batchIndex": float64(1), "batchCount": float64(2)}},
			}
			if example.canvas {
				req.ProjectID = "canvas"
				req.Input["metadata"] = map[string]any{"nodeId": "original", "serverDelivery": true, "clientOperationId": "media-test"}
				nodes := strings.ReplaceAll(strings.Replace(waitingCanvasNode, `"image"`, `"`+example.mode+`"`, 1), `"taskId":"$task"`, `"taskClientOperationId":"media-test","serverDelivery":true`)
				if err := db.Create(&model.CanvasProject{ID: req.ProjectID, UserID: owner, Title: "board", Revision: 1, PayloadJSON: `{"id":"canvas","title":"board","nodes":` + nodes + `,"connections":[],"chatSessions":[]}`}).Error; err != nil {
					t.Fatal(err)
				}
			}
			if _, err := svc.TeamWorkspaceTask("outsider", "team", req, true); err == nil {
				t.Fatal("非成员可报价")
			}
			req.Input["referenceImages"] = []any{map[string]any{"storageKey": "resource:personal-ref"}}
			if _, err := svc.TeamWorkspaceTask("worker", "team", req, true); err == nil {
				t.Fatal("个人参考资源可用于团队任务")
			}
			req.Input["referenceImages"] = []any{map[string]any{"storageKey": "resource:team-ref"}}
			if example.mode == "video" {
				req.Operation = "image_to_video"
				t.Setenv("CANVAS_PUBLIC_BASE_URL", "")
				if _, err := svc.TeamWorkspaceTask("worker", "team", req, true); err == nil || !strings.Contains(err.Error(), "CANVAS_PUBLIC_BASE_URL") {
					t.Fatalf("本地素材缺少供应商访问地址应在报价时提示配置：%v", err)
				}
				t.Setenv("CANVAS_PUBLIC_BASE_URL", "https://canvas.example.com")
				if _, err := svc.TeamWorkspaceTask("worker", "team", req, true); err != nil {
					t.Fatalf("团队图生视频应允许使用本地原件签名地址：%v", err)
				}
				req.Operation = example.operation
			} else if _, err := svc.TeamWorkspaceTask("worker", "team", req, true); err != nil {
				t.Fatalf("团队图片引用报价失败：%v", err)
			}
			delete(req.Input, "referenceImages")
			quote, err := svc.TeamWorkspaceTask("worker", "team", req, true)
			if err != nil {
				t.Fatal(err)
			}
			charge := quote.(map[string]int64)["maxChargeMicrocredits"]
			if charge != example.charge {
				t.Fatalf("报价为 %d，预期为 %d", charge, example.charge)
			}
			accountID := model.TeamMemberCreditAccountID("worker-member")
			before, err := svc.repo.CreditAccountByID(accountID)
			if err != nil {
				t.Fatal(err)
			}
			lower := charge - 1
			req.MaxChargeMicrocredits = &lower
			if _, err := svc.TeamWorkspaceTask("worker", "team", req, false); err == nil {
				t.Fatal("超过确认上限仍可提交")
			}
			req.MaxChargeMicrocredits = &charge
			result, err := svc.TeamWorkspaceTask("worker", "team", req, false)
			if err != nil {
				t.Fatal(err)
			}
			task := result.(*model.Task)
			if example.canvas {
				bound, err := svc.repo.CanvasProjectForUser(owner, req.ProjectID)
				if err != nil || bound.Revision != 2 || !strings.Contains(bound.PayloadJSON, task.ID) || !task.ServerDelivery {
					t.Fatal("团队接单必须同时绑定节点", err)
				}
			}
			replayed, err := svc.TeamWorkspaceTask("worker", "team", req, false)
			if err != nil || replayed.(*model.Task).ID != task.ID {
				t.Fatalf("重复提交未复用任务：%v", err)
			}
			reserved, err := svc.repo.CreditAccountByID(accountID)
			if err != nil || reserved.ReservedMicrocredits != charge || reserved.AvailableMicrocredits != before.AvailableMicrocredits-charge {
				t.Fatalf("团队冻结额不符：%+v，%v", reserved, err)
			}
			if _, err := svc.repo.TaskForUser("worker", task.ID); !errors.Is(err, gorm.ErrRecordNotFound) {
				t.Fatalf("任务出现在个人空间：%v", err)
			}
			claimed, err := svc.repo.ClaimNextTask("media-worker", time.Minute)
			if err != nil || claimed == nil || claimed.ID != task.ID {
				t.Fatalf("未领取团队任务：%v", err)
			}
			if example.mode == "video" {
				// 使用已存储的检查点模拟视频供应商已返回作品，继续走真实 Worker 登记和结算。
				resource := model.Resource{ID: "generated-video", UserID: owner, Kind: "video", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: "generated-video", MimeType: "video/mp4", Size: 80, DurationMs: 5000, UploadKey: mediaUploadKey(task.ID, 0)}
				if err := writeLocalResourceObject(svc.resourceObjectPath(resource.ObjectKey), strings.NewReader(strings.Repeat("v", int(resource.Size)))); err != nil {
					t.Fatal(err)
				}
				if err := db.Create(&resource).Error; err != nil {
					t.Fatal(err)
				}
				checkpoint := &mediaCheckpoint{Mode: "video", StartedAt: time.Now(), Items: []mediaCheckpointItem{{ResourceID: resource.ID, MIMEType: resource.MimeType}}}
				if err := svc.saveMediaCheckpoint(claimed, checkpoint, "register"); err != nil {
					t.Fatal(err)
				}
			}
			if err := svc.taskWorker().processClaimedTask(claimed, nil); err != nil {
				t.Fatal(err)
			}
			if example.mode == "image" && calls.Load() != 1 {
				t.Fatalf("图片提交次数为 %d", calls.Load())
			}
			completed, err := svc.repo.TaskForUser(owner, task.ID)
			if err != nil || completed.Status != model.TaskStatusSucceeded || !strings.Contains(completed.ResultJSON, "/api/teams/team/workspace/resources/") {
				t.Fatalf("团队结果路径错误：%+v，%v", completed, err)
			}
			if example.canvas {
				if err := svc.scanCanvasTaskDeliveries(t.Context(), completed.CompletedAt.Add(time.Minute)); err != nil {
					t.Fatal(err)
				}
				var job model.CanvasTaskDelivery
				if err := db.First(&job, "task_id = ?", task.ID).Error; err != nil || job.State != model.CanvasDeliveryConfirmed || job.Revision != 3 || job.UserID != owner {
					t.Fatalf("团队画布交付错误：%+v，%v", job, err)
				}
			}
			asset, err := svc.repo.AssetForUser(owner, generationMediaAssetID(task.ID, 0))
			if err != nil || asset.CreatedBy != "worker" || asset.Kind != example.mode {
				t.Fatalf("团队素材归属错误：%+v，%v", asset, err)
			}
			order, err := svc.repo.BillingOrder(claimed.BillingOrderID)
			if err != nil || order.Status != model.BillingStatusSettled || order.ActualAmountMicrocredits != charge || order.BillingAccountID != accountID || order.TeamID != "team" {
				t.Fatalf("团队订单结算错误：%+v，%v", order, err)
			}
			if example.canvas {
				if _, err := svc.mediaRecoveryOrder(completed); err != nil {
					t.Fatal("提交成员应能核对原团队订单", err)
				}
				foreign := *completed
				foreign.ID = "different-task"
				if _, err := svc.mediaRecoveryOrder(&foreign); err == nil {
					t.Fatal("其他任务不能使用原订单")
				}
				if err := db.Model(&model.TeamMembership{}).Where("id = ?", order.MembershipID).Update("status", model.TeamLeft).Error; err != nil {
					t.Fatal(err)
				}
				if _, err := svc.mediaRecoveryOrder(completed); err == nil {
					t.Fatal("失效的成员身份不能恢复团队结果")
				}
			}
			personal, err := svc.repo.CreditAccount("worker")
			if err != nil || personal.AvailableMicrocredits != 1234 || personal.ReservedMicrocredits != 0 {
				t.Fatalf("个人余额发生变化：%+v，%v", personal, err)
			}
		})
	}
}
