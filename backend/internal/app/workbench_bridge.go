package app

import (
	"context"
	"maps"
	"strings"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/workbench"
)

const (
	WorkbenchKindImage = workbench.KindImage
	WorkbenchKindVideo = workbench.KindVideo
)

type (
	WorkbenchToolInput   = workbench.ToolInput
	WorkbenchPresetInput = workbench.PresetInput
	WorkbenchToolView    = workbench.ToolView
	WorkbenchPresetView  = workbench.PresetView
	WorkbenchTaskInput   = workbench.TaskInput
)

type workbenchAdminGate struct{ svc *Service }

func (g workbenchAdminGate) RequireAdmin(user *model.User) error {
	if g.svc == nil {
		return Unauthorized("请先登录")
	}
	return g.svc.RequireAdmin(user)
}
func (g workbenchAdminGate) AppendAudit(actor *model.User, action, targetType, targetID, summary string, metadata any) error {
	if g.svc == nil {
		return Unauthorized("请先登录")
	}
	return g.svc.appendAdminAudit(actor, action, targetType, targetID, summary, metadata)
}

func (g workbenchAdminGate) WorkbenchResourceAccess(resourceID string) (string, error) {
	if g.svc == nil {
		return "", Unauthorized("请先登录")
	}
	resource, err := g.svc.repo.Resource(strings.TrimSpace(resourceID))
	if err != nil {
		return "", NotFound("工具展示资源不存在")
	}
	if resource.Kind != "image" && resource.Kind != "video" && resource.Kind != "audio" || resource.Status != model.ResourceStatusReady {
		return "", BadAuthRequest("工具展示资源不可用")
	}
	access, err := g.svc.resolveResourceAccess(resource, ResourceAccessOptions{Purpose: assets.PurposeDisplay})
	if err != nil {
		return "", err
	}
	return access.URL, nil
}

func (s *Service) workbenchDomain() *workbench.Service {
	if s == nil {
		return workbench.New(nil, nil, nil)
	}
	if s.workbench != nil {
		return s.workbench
	}
	return workbench.New(s.repo, workbenchAdminGate{svc: s}, workbenchAdminGate{svc: s})
}

func (s *Service) EnsureBuiltinWorkbenchCatalog() error {
	return s.workbenchDomain().EnsureBuiltinCatalog()
}

func (s *Service) PublicWorkbenchTools(kind string) ([]WorkbenchToolView, error) {
	if kind == workbench.KindImage {
		if err := s.RequireFeature(FeatureImageWorkbench); err != nil {
			return nil, err
		}
	} else if kind == workbench.KindVideo {
		if err := s.RequireFeature(FeatureVideoWorkbench); err != nil {
			return nil, err
		}
	} else {
		return nil, BadAuthRequest("工作台类型无效")
	}
	return s.workbenchDomain().PublicTools(kind)
}

func (s *Service) AdminWorkbenchTools(actor *model.User, kind string) ([]WorkbenchToolView, error) {
	return s.workbenchDomain().AdminTools(actor, kind)
}
func (s *Service) CreateWorkbenchTool(actor *model.User, req WorkbenchToolInput) (*WorkbenchToolView, error) {
	return s.workbenchDomain().CreateTool(actor, req)
}
func (s *Service) UpdateWorkbenchTool(actor *model.User, id string, req WorkbenchToolInput) (*WorkbenchToolView, error) {
	return s.workbenchDomain().UpdateTool(actor, id, req)
}
func (s *Service) SetWorkbenchToolEnabled(actor *model.User, id string, enabled bool) error {
	return s.workbenchDomain().SetToolEnabled(actor, id, enabled)
}
func (s *Service) CreateWorkbenchPreset(actor *model.User, req WorkbenchPresetInput) (*WorkbenchPresetView, error) {
	return s.workbenchDomain().CreatePreset(actor, req)
}
func (s *Service) UpdateWorkbenchPreset(actor *model.User, id string, req WorkbenchPresetInput) (*WorkbenchPresetView, error) {
	return s.workbenchDomain().UpdatePreset(actor, id, req)
}
func (s *Service) SetWorkbenchPresetEnabled(actor *model.User, id string, enabled bool) error {
	return s.workbenchDomain().SetPresetEnabled(actor, id, enabled)
}

func (s *Service) CreateWorkbenchTask(userID string, req WorkbenchTaskInput, traceID, requestID string) (*model.Task, error) {
	task, err := s.prepareWorkbenchTask(userID, "", req, traceID, requestID)
	if err != nil {
		return nil, err
	}
	return s.CreateTask(userID, task)
}

func (s *Service) TeamWorkbenchTask(actorID, teamID string, req WorkbenchTaskInput, traceID, requestID string, quoteOnly bool) (any, error) {
	task, err := s.prepareWorkbenchTask(actorID, teamID, req, traceID, requestID)
	if err != nil {
		return nil, err
	}
	return s.TeamWorkspaceTask(actorID, teamID, task, quoteOnly)
}

func (s *Service) prepareWorkbenchTask(actorID, teamID string, req WorkbenchTaskInput, traceID, requestID string) (CreateTaskRequest, error) {
	projectID := strings.TrimSpace(req.EcommerceProjectID)
	owner, err := s.WorkspaceContentKey(actorID, teamID)
	if err != nil {
		return CreateTaskRequest{}, err
	}
	if teamID != "" && projectID != "" {
		return CreateTaskRequest{}, BadAuthRequest("团队工作台不能关联个人电商项目")
	}
	if err := s.requireTaskGenerationFeatures(owner, "", "canvas_"+req.Kind, "", req.Kind, map[string]any{"metadata": map[string]any{"ecommerceProjectId": projectID}}); err != nil {
		return CreateTaskRequest{}, err
	}
	if req.Kind != WorkbenchKindImage && req.Kind != WorkbenchKindVideo {
		return CreateTaskRequest{}, BadAuthRequest("工作台类型无效")
	}
	resolved, err := s.workbenchDomain().ResolveTask(owner, req)
	if err != nil {
		return CreateTaskRequest{}, err
	}
	var providerConfig map[string]any
	if teamID == "" {
		providerConfig, err = s.resolveWorkbenchProviderConfig(actorID, req.Kind, resolved.Operation, resolved.Model, resolved.LogicalModelID, resolved.ChannelID, resolved.Parameters, resolved.Input)
	} else {
		providerConfig, err = workbenchProviderIntent(req.Kind, resolved.Model, resolved.LogicalModelID, resolved.ChannelID, resolved.Parameters)
	}
	if err != nil {
		return CreateTaskRequest{}, err
	}
	resolved.Input["config"] = providerConfig
	if projectID != "" {
		resolved.Input["metadata"].(map[string]any)["ecommerceProjectId"] = projectID
	}
	modelName, ok := providerConfig["model"].(string)
	if !ok || strings.TrimSpace(modelName) == "" {
		return CreateTaskRequest{}, BadAuthRequest("所选系统模型不可用")
	}
	if teamID != "" {
		resolved.Input, err = normalizeTaskInput(resolved.Input)
		if err != nil {
			return CreateTaskRequest{}, err
		}
	}
	task := CreateTaskRequest{ProjectID: projectID, Type: resolved.TaskType, Operation: resolved.Operation, Prompt: resolved.Prompt, Model: modelName, LogicalModelID: resolved.LogicalModelID, Input: resolved.Input, TraceID: traceID, RequestID: requestID, workbenchKind: req.Kind}
	if teamID != "" {
		task.MaxChargeMicrocredits, task.IdempotencyKey = req.MaxChargeMicrocredits, req.IdempotencyKey
	}
	return task, nil
}

func (s *Service) WorkbenchTasks(userID, kind string, activeOnly bool, limit int) ([]TaskSummary, error) {
	return s.workbenchTasks(userID, kind, activeOnly, limit, nil)
}

func (s *Service) workbenchTasks(userID, kind string, activeOnly bool, limit int, member *model.TeamMembership) ([]TaskSummary, error) {
	if kind != WorkbenchKindImage && kind != WorkbenchKindVideo {
		return nil, BadAuthRequest("工作台类型无效")
	}
	return s.TasksWithOptions(userID, TaskListOptions{Limit: limit, ActiveOnly: activeOnly, WorkbenchKind: kind, Member: member})
}

func (s *Service) TeamWorkbenchTasks(actorID, teamID, kind string, activeOnly bool, limit int) ([]TaskSummary, error) {
	member, err := s.requireTeamMember(actorID, teamID, teamContent)
	if err != nil {
		return nil, err
	}
	return s.workbenchTasks(model.TeamContentKey(teamID), kind, activeOnly, limit, member)
}

func (s *Service) CancelTeamWorkbenchTask(ctx context.Context, actorID, teamID, taskID string) (*model.Task, error) {
	return s.cancelTeamTask(ctx, actorID, teamID, taskID, true)
}

func (s *Service) CancelWorkspaceTask(ctx context.Context, actorID, teamID, taskID string) (*model.Task, error) {
	if teamID == "" {
		return s.CancelTask(ctx, actorID, taskID)
	}
	return s.cancelTeamTask(ctx, actorID, teamID, taskID, false)
}

func (s *Service) cancelTeamTask(ctx context.Context, actorID, teamID, taskID string, workbench bool) (*model.Task, error) {
	member, err := s.requireTeamMember(actorID, teamID, teamContent)
	if err != nil {
		return nil, err
	}
	owner := model.TeamContentKey(teamID)
	task, err := s.repo.TaskForUser(owner, taskID)
	if err != nil {
		return nil, teamNotFound(err)
	}
	if workbench {
		if task.WorkbenchKind != WorkbenchKindImage && task.WorkbenchKind != WorkbenchKindVideo {
			return nil, NotFound("工作台任务不存在")
		}
	} else if !isCanvasGeneration(*task) {
		return nil, NotFound("画布任务不存在")
	}
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		return nil, teamNotFound(err)
	}
	if !memberSubmittedTask(member, task, order) {
		return nil, Forbidden("只有提交任务的团队成员可以取消")
	}
	return s.taskLifecycle().cancelTaskWithIntent(ctx, owner, task.ID, model.TaskCancellationIntent{Source: model.TaskCancellationUserRequest, ActorID: actorID})
}

func workbenchProviderIntent(kind, modelName, logicalModelID, channelID string, parameters map[string]any) (map[string]any, error) {
	config := map[string]any{"mode": kind}
	if kind == WorkbenchKindImage {
		for _, key := range []string{"size", "quality", "imageResolution", "count"} {
			if value, exists := parameters[key]; exists {
				config[key] = providerConfigOptionValue(value)
			}
		}
		if _, ok := parameters["aspectRatio"]; ok {
			// 路由以 imageParameters 为完整选项集。顶层 aspectRatio 会被当成 size。
			config["imageParameters"] = maps.Clone(parameters)
		}
	} else if kind == WorkbenchKindVideo {
		for inputKey, configKey := range map[string]string{
			"seconds": "videoSeconds", "ratio": "size", "resolution": "vquality",
			"generateAudio": "videoGenerateAudio", "watermark": "videoWatermark",
		} {
			if value, exists := parameters[inputKey]; exists {
				config[configKey] = providerConfigOptionValue(value)
			}
		}
	} else {
		return nil, BadAuthRequest("工作台类型无效")
	}
	if logicalModelID != "" {
		config["model"] = modelName
		return config, nil
	}
	channelID = strings.TrimSpace(channelID)
	modelName = strings.TrimSpace(modelName)
	if channelID == "" || modelName == "" {
		return nil, BadAuthRequest("所选系统模型不可用")
	}
	config["channelId"] = channelID
	config["model"] = modelName
	return config, nil
}

func (s *Service) resolveWorkbenchProviderConfig(userID, kind, operation, modelName, logicalModelID, channelID string, parameters map[string]any, input map[string]any) (map[string]any, error) {
	config, err := workbenchProviderIntent(kind, modelName, logicalModelID, channelID, parameters)
	if err != nil || logicalModelID != "" {
		return config, err
	}
	input["config"] = config
	// Match CreateTask's JSON shape so reference counts affect admission and pricing.
	normalizedInput, err := normalizeTaskInput(input)
	if err != nil {
		return nil, err
	}
	access, err := s.userGroupAccess(userID)
	if err != nil {
		return nil, err
	}
	resolved, err := s.resolveSystemChannelModelSelection(access, normalizedInput, "canvas_"+kind, operation)
	if err != nil {
		return nil, err
	}
	providerConfig, _ := resolved["config"].(map[string]any)
	if len(providerConfig) == 0 {
		return nil, BadAuthRequest("所选系统模型不可用")
	}
	return providerConfig, nil
}
