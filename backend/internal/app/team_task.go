package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func memberSubmittedTask(member *model.TeamMembership, task *model.Task, order *model.BillingOrder) bool {
	return order.ID == task.BillingOrderID && order.TaskID == task.ID && order.TeamID == member.TeamID && order.MembershipID == member.ID && order.UserID == member.UserID
}

func teamTaskCancellable(task *model.Task) bool {
	return (isCanvasGeneration(*task) || task.WorkbenchKind == WorkbenchKindImage || task.WorkbenchKind == WorkbenchKindVideo) &&
		(task.Status == model.TaskStatusQueued || task.Status == model.TaskStatusRunning) && task.BillingOrderID != "" && task.ProviderCancelStatus == "" && !taskUpstreamSubmitted(task)
}

type teamTaskContext struct {
	member      *model.TeamMembership
	storageKey  string
	canvasID    string
	canvasTitle string
	attribution model.TeamCostAttribution
	req         CreateTaskRequest
}

func (s *Service) prepareTeamTaskContext(actorID, teamID string, req CreateTaskRequest, quoteOnly bool) (*teamTaskContext, error) {
	if err := s.RequireFeature(FeatureTeams); err != nil {
		return nil, err
	}
	if err := s.RequireFeature(FeatureCredits); err != nil {
		return nil, err
	}
	member, err := s.requireTeamMember(actorID, teamID, teamContent)
	if err != nil {
		return nil, err
	}
	mode := stringValue(req.Input["mode"])
	if !teamGenerationOperation(mode, req.Type, req.Operation) || req.Input["agentRequests"] != nil {
		return nil, BadAuthRequest("当前团队不支持此模型任务操作")
	}
	storageKey := model.TeamContentKey(teamID)
	canvasID := req.ProjectID
	var canvasTitle string
	if canvasID != "" {
		canvas, err := s.repo.CanvasProjectMetadataForUser(storageKey, canvasID)
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				if req.Canvas != nil && len(req.Canvas.Operations) > 0 && req.Canvas.Operations[0].Type == "create_canvas" {
					_ = json.Unmarshal(req.Canvas.Operations[0].Patch["title"], &canvasTitle)
				} else if !quoteOnly {
					return nil, teamNotFound(err)
				}
			} else {
				return nil, teamNotFound(err)
			}
		} else {
			canvasTitle = canvas.Title
		}
	}
	metadata, _ := req.Input["metadata"].(map[string]any)
	attribution := model.TeamOrderAttribution(canvasID, canvasTitle, metadata)
	if len(attribution.TeamShotID) > 512 || len(attribution.TeamNodeID) > 256 || len([]rune(attribution.TeamShotTitle)) > 240 {
		return nil, BadAuthRequest("镜头编号、节点编号或镜头名称过长")
	}
	req.Input, err = s.teamGenerationInput(storageKey, mode, req)
	if err != nil {
		return nil, err
	}
	req.ProjectID = ""
	req.contentOwnerID = storageKey
	req.teamCanvasID = canvasID
	return &teamTaskContext{member: member, storageKey: storageKey, canvasID: canvasID, canvasTitle: canvasTitle, attribution: attribution, req: req}, nil
}

func (s *Service) TeamWorkspaceTask(actorID, teamID string, req CreateTaskRequest, quoteOnly bool) (any, error) {
	originalReq := req
	context, err := s.prepareTeamTaskContext(actorID, teamID, req, quoteOnly)
	if err != nil {
		return nil, err
	}
	member := context.member
	storageKey := context.storageKey
	canvasID := context.canvasID
	attribution := context.attribution
	mode := stringValue(originalReq.Input["mode"])
	var id, digest string
	if !quoteOnly {
		if strings.TrimSpace(originalReq.IdempotencyKey) == "" || len(originalReq.IdempotencyKey) > 160 || originalReq.MaxChargeMicrocredits == nil || *originalReq.MaxChargeMicrocredits < 0 {
			return nil, BadAuthRequest("请确认积分上限并提供提交标识")
		}
		identity := sha256.Sum256([]byte(member.ID + "\x00" + originalReq.IdempotencyKey))
		id = hex.EncodeToString(identity[:16])
		reqCopy := originalReq
		reqCopy.Canvas = nil
		raw, err := json.Marshal(reqCopy)
		if err != nil {
			return nil, err
		}
		hash := sha256.Sum256(raw)
		digest = hex.EncodeToString(hash[:])
		if saved, err := s.repo.TaskForUser(storageKey, id); err == nil {
			if saved.SubmissionHash != digest {
				return nil, BadAuthRequest("同一提交标识不能修改生成参数")
			}
			return s.WorkspaceTask(storageKey, id, member)
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}
	prepared := &creationTaskPreparation{}
	context.req.creationPrepare = prepared
	task, err := s.CreateTask(actorID, context.req)
	if err != nil {
		return nil, err
	}
	order := prepared.Order
	if order == nil || order.Capability != mode || !model.SupportsBillingMode(order.Capability, order.BillingMode) {
		return nil, BadAuthRequest("模型不支持团队积分封顶")
	}
	if err := s.validateTeamGenerationMediaTransport(task); err != nil {
		return nil, err
	}
	if quoteOnly {
		return map[string]int64{"maxChargeMicrocredits": order.AmountMicrocredits}, nil
	}
	if order.AmountMicrocredits > *originalReq.MaxChargeMicrocredits {
		reason := ErrorReason("team_generation_quote_changed")
		if mode == "text" {
			reason = "team_text_quote_changed"
		}
		return nil, teamError(409, reason, "当前报价超过已确认上限，请重新报价")
	}
	var input map[string]any
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		return nil, err
	}
	if err := s.protectTaskSecrets(input); err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	task.InputJSON = string(encoded)
	metadata, _ := context.req.Input["metadata"].(map[string]any)
	if metadata["serverDelivery"] == true && !canvasSubmissionFromInput(task.InputJSON).ServerDelivery {
		return nil, BadAuthRequest("画布生成任务参数无效")
	}
	task.ID, task.SubmissionHash, task.ProjectID, task.BillingOrderID = id, digest, canvasID, order.ID
	task.AuthorizedChargeMicrocredits = order.AmountMicrocredits
	if context.req.creationSubmissionID != "" {
		task.CreationSubmissionID = &context.req.creationSubmissionID
	}
	order.TaskID, order.IdempotencyKey, order.TeamID, order.MembershipID = id, "task:"+id, teamID, member.ID
	if retryOf, ok := metadata["retryOf"].(string); ok && retryOf != "" && canvasID != "" {
		original, err := s.repo.TeamRetryShot(teamID, canvasID, retryOf, mode)
		if err != nil {
			return nil, err
		}
		attribution.CanvasCreationID = original.CanvasCreationID
		if original.TeamShotID != "" {
			attribution.TeamShotID, attribution.TeamShotTitle = original.TeamShotID, original.TeamShotTitle
		}
	}
	if canvasID != "" {
		attribution.CanvasTarget, err = canvasTarget(metadata, mode)
		if err != nil {
			return nil, err
		}
	}
	order.TeamCostAttribution = attribution
	order.Scene, order.BillingAccountID, order.ChargeLimitSet, order.ChargeLimitMicrocredits = "team_"+mode, model.TeamMemberCreditAccountID(member.ID), true, order.AmountMicrocredits
	policy, err := s.RuntimePolicy()
	if err != nil {
		return nil, err
	}
	if err := s.createTaskWithinStorageQuota(task, order, policy, originalReq.Canvas); err != nil {
		if saved, lookupErr := s.repo.TaskForUser(storageKey, id); lookupErr == nil && saved.SubmissionHash == digest {
			return s.WorkspaceTask(storageKey, id, member)
		}
		if errors.Is(err, repository.ErrInsufficientCredits) {
			return nil, teamError(409, "team_credits_insufficient", "当前团队可用额度不足")
		}
		return nil, teamWalletError(err)
	}
	task.CanCancel = teamTaskCancellable(task)
	return taskForOutput(*task), nil
}

func (s *Service) validateTeamGenerationMediaTransport(task *model.Task) error {
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(task.InputJSON), &input); err != nil {
		return err
	}
	if metadataString(input.Metadata, "videoDraftProviderTaskId") != "" {
		return nil
	}
	if len(input.ReferenceImages)+len(input.ReferenceVideos)+len(input.ReferenceAudios) == 0 && input.Mask == nil {
		return nil
	}
	config, err := s.resolveProviderConfig(input.Config, task)
	if err != nil {
		return err
	}
	input.Config = config
	ctx := withProtocolRegistry(context.Background(), config.registry)
	if err := validateReferenceTransportProtocol(ctx, input); err != nil {
		return BadAuthRequest(err.Error())
	}
	groups, err := input.referenceGroups(providerMediaHydrationPolicyFor(ctx, input))
	if err != nil {
		return BadAuthRequest(err.Error())
	}
	for _, group := range groups {
		if !group.policy.requireURL && !group.policy.preferURL {
			continue
		}
		for _, media := range group.media {
			id, stored := strings.CutPrefix(media.StorageKey, "resource:")
			if !stored || id == "" {
				return BadAuthRequest("请先将参考素材上传到当前团队或选择官方素材")
			}
			resource, err := assets.ReferenceResource(s.repo, task.UserID, id)
			if err != nil {
				return teamNotFound(err)
			}
			if !group.policy.requireURL && !resourceUsesObjectStorage(resource) {
				continue
			}
			if _, err := s.providerResourceURL(resource, time.Time{}); err != nil {
				return err
			}
		}
	}
	return nil
}

func teamGenerationOperation(mode, taskType, operation string) bool {
	if taskType != "canvas_"+mode {
		return false
	}
	switch mode {
	case "text", "audio":
		return operation == mode
	case "image":
		switch operation {
		case "image", "text_to_image", "image_to_image", imageUpscaleOperation:
			return true
		}
	case "video":
		// 具体操作由 CreateTask 的模型路由和 ValidateTaskCapability 按同一份模型能力校验。
		return operation != "" && operation == strings.TrimSpace(operation)
	}
	return false
}

func (s *Service) teamGenerationInput(owner, mode string, req CreateTaskRequest) (map[string]any, error) {
	config, _ := req.Input["config"].(map[string]any)
	channelID := strings.TrimSpace(stringValue(config["channelId"]))
	if req.LogicalModelID == "" && channelID == "" {
		return nil, BadAuthRequest("请选择系统模型")
	}
	selected := map[string]any{"channelId": channelID, "model": stringValue(config["model"]), "priceTierId": stringValue(config["priceTierId"])}
	metadata, _ := req.Input["metadata"].(map[string]any)
	context := make(map[string]any)
	if metadata["serverDelivery"] == true {
		context["serverDelivery"] = true
		if mode == "text" && metadata["edit"] == "list" {
			context["edit"] = "list"
		}
	}
	for _, key := range []string{"resolvedCharacterVersions", "skillIds", "skillVersions", "skillFiles", "styleProfileJson", "styleExecutionPlan"} {
		if value, ok := metadata[key]; ok {
			context[key] = value
		}
	}
	for _, key := range []string{"conversationId", "messageId", "nodeId", "sourceNodeId", "clientOperationId", "attemptGroupId", "assetTitle", "videoDraftSourceTaskId", "retryOf"} {
		if value, ok := metadata[key].(string); ok {
			context[key] = value
		}
	}
	if mode == "text" && metadata["edit"] == "layer-planning" {
		context["edit"] = "layer-planning"
	}
	if mode == "image" {
		// 保留编辑类型供交付时区分可直接回写的结果和需要合成的原件。
		if metadata["layerDecomposition"] == true {
			context["layerDecomposition"] = true
		}
		if edit, ok := metadata["edit"].(string); ok && edit != "" {
			context["edit"] = edit
		}
	}
	if mode == "video" {
		for _, key := range []string{"videoCameraMoveId", "videoCameraMovePrompt", "videoStartFrameNodeId", "videoEndFrameNodeId", "videoMiddleFrameNodeIds"} {
			if value, ok := metadata[key]; ok {
				context[key] = value
			}
		}
		for _, key := range []string{"videoDraft", "videoDraftReferenceOnly"} {
			if value, ok := metadata[key].(bool); ok {
				context[key] = value
			}
		}
	}
	if metadata["source"] == "create-page" {
		context["source"] = "create-page"
	}
	if req.workbenchKind == mode && metadata["source"] == "workbench" {
		for _, key := range []string{"source", "workbenchKind", "workbench", "workbenchToolId", "workbenchToolName", "workbenchToolVersion", "workbenchPresetId", "workbenchPresetName", "workbenchPresetVersion", "workbenchPresetPrompt"} {
			if value, ok := metadata[key]; ok {
				context[key] = value
			}
		}
	}
	input := map[string]any{"mode": mode, "prompt": req.Prompt, "config": selected, "metadata": context}
	for _, field := range []struct{ key, kind string }{{"referenceImages", "image"}, {"referenceVideos", "video"}, {"referenceAudios", "audio"}} {
		raw := req.Input[field.key]
		if raw == nil {
			continue
		}
		list, ok := raw.([]any)
		unsupported := mode == "text" && field.kind == "audio" || mode == "image" && field.kind != "image" || mode == "audio" && field.kind == "video"
		if !ok || len(list) > 0 && unsupported {
			return nil, BadAuthRequest("当前生成模式不支持这类参考素材")
		}
		refs := make([]map[string]any, 0, len(list))
		for _, item := range list {
			ref, err := s.teamGenerationReference(owner, field.kind, item)
			if err != nil {
				return nil, err
			}
			refs = append(refs, ref)
		}
		input[field.key] = refs
	}
	if mode == "text" {
		outputBudget := maxOutputTokens(req.Input)
		options, _ := req.Input["textOptions"].(map[string]any)
		input["maxOutputTokens"], input["textHistory"] = outputBudget, req.Input["textHistory"]
		input["textOptions"] = map[string]any{"maxOutputTokens": outputBudget, "stream": options["stream"], "thinkingLevel": options["thinkingLevel"]}
		return input, nil
	}
	if options, ok := req.Input["capabilityOptions"].(map[string]any); ok {
		input["capabilityOptions"] = options
	}
	if mode == "audio" {
		for _, key := range []string{"resolvedCharacterVoiceKey", "audioVoiceBindings"} {
			if value, ok := metadata[key]; ok {
				context[key] = value
			}
		}
		for _, key := range []string{"audioMode", "audioVoice", "audioFormat", "audioSpeed", "audioLanguage", "audioDialect", "audioInstructions"} {
			if value, ok := config[key]; ok {
				selected[key] = value
			}
		}
		return input, nil
	}
	for _, key := range []string{"size", "quality", "imageResolution", "imageParameters", "transparentBackground", "count", "videoSeconds", "vquality", "videoGenerateAudio", "videoWatermark"} {
		if value, ok := config[key]; ok {
			selected[key] = value
		}
	}
	for _, key := range []string{"batchIndex", "batchCount"} {
		if value, ok := metadata[key].(float64); ok {
			context[key] = value
		}
	}
	if mode == "video" {
		context["videoEditOperation"] = req.Operation
		if req.Operation == VideoProcessingOperationEnhance || videoSourceTaskType(req.Operation) != "" {
			if options, ok := metadata["providerOptions"].(map[string]any); ok {
				context["providerOptions"] = options
			}
		}
		if req.Operation == VideoProcessingOperationEraseSubtitles {
			if region, ok := metadata["subtitleEraseRegion"]; ok {
				context["subtitleEraseRegion"] = region
			}
		}
		if value, ok := config["videoArkPrivateAssetUpload"]; ok {
			selected["videoArkPrivateAssetUpload"] = value
		}
	} else if raw := req.Input["mask"]; raw != nil {
		mask, err := s.teamGenerationReference(owner, "image", raw)
		if err != nil {
			return nil, err
		}
		input["mask"] = mask
	}
	return input, nil
}

func (s *Service) teamGenerationReference(owner, kind string, raw any) (map[string]any, error) {
	ref, _ := raw.(map[string]any)
	key := stringValue(ref["storageKey"])
	id, ok := strings.CutPrefix(key, "resource:")
	if !ok || validCanvasResourceID(id) != id || id == "" {
		return nil, BadAuthRequest("请选择当前团队或官方素材库中的参考素材")
	}
	resource, err := assets.ReferenceResource(s.repo, owner, id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("参考素材不存在或当前团队无权引用")
	}
	if err != nil {
		return nil, err
	}
	if resource.Status != model.ResourceStatusReady || !strings.HasPrefix(strings.ToLower(resource.MimeType), kind+"/") {
		return nil, BadAuthRequest("参考素材类型不匹配或尚未就绪")
	}
	// id 是画布节点标识，用于首、中、尾帧排序。资源归属只按已校验的 storageKey 判定。
	result := map[string]any{
		"storageKey": key, "id": stringValue(ref["id"]), "name": stringValue(ref["name"]), "type": resource.MimeType, "mimeType": resource.MimeType,
		"bytes": resource.Size, "width": resource.Width, "height": resource.Height, "durationMs": resource.DurationMs,
		"role": stringValue(ref["role"]), "slotKey": stringValue(ref["slotKey"]),
	}
	if hasFace, ok := ref["hasFace"].(bool); ok && kind == "image" {
		result["hasFace"] = hasFace
	}
	return result, nil
}

func (s *Service) taskModelActor(task *model.Task) (string, error) {
	if membershipID, teamAgent := model.TeamAgentMembershipID(task.UserID); teamAgent {
		order, err := s.repo.BillingOrder(task.BillingOrderID)
		if err != nil {
			return "", err
		}
		if order.TaskID != task.ID || order.TeamID == "" || order.MembershipID != membershipID || order.UserID == "" {
			return "", repository.ErrTeamWalletForbidden
		}
		return order.UserID, nil
	}
	teamID, team := model.TeamIDFromContentKey(task.UserID)
	if !team {
		return task.UserID, nil
	}
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		return "", err
	}
	if order.TaskID != task.ID || order.TeamID != teamID || order.UserID == "" {
		return "", repository.ErrTeamWalletForbidden
	}
	return order.UserID, nil
}

func (s *Service) authorizeQueuedTeamTask(task *model.Task, teamID string) error {
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		return err
	}
	return s.authorizeTeamTaskOrder(task, teamID, order)
}

func (s *Service) authorizeTeamTaskOrder(task *model.Task, teamID string, order *model.BillingOrder) error {
	if err := s.RequireFeature(FeatureTeams); err != nil {
		return err
	}
	if err := s.RequireFeature(FeatureCredits); err != nil {
		return err
	}
	member, err := s.requireTeamMember(order.UserID, teamID, teamContent)
	if err != nil {
		return err
	}
	if order.ID != task.BillingOrderID || order.TaskID != task.ID || order.TeamID != teamID || member.ID != order.MembershipID {
		return repository.ErrTeamWalletForbidden
	}
	if membershipID, teamAgent := model.TeamAgentMembershipID(task.UserID); teamAgent && order.MembershipID != membershipID {
		return repository.ErrTeamWalletForbidden
	}
	return nil
}
