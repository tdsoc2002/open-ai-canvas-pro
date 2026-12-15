package app

import (
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type TaskHistoryPage struct {
	Tasks      []TaskSummary `json:"tasks"`
	NextCursor string        `json:"nextCursor,omitempty"`
}

type CanvasActiveTaskSummary struct {
	Total int64         `json:"total"`
	Tasks []TaskSummary `json:"tasks"`
}

func (s *Service) CanvasActiveTasks(userID, projectID string, member *model.TeamMembership) (*CanvasActiveTaskSummary, error) {
	projectID = strings.TrimSpace(projectID)
	if projectID == "" {
		return nil, BadAuthRequest("必须指定画布")
	}
	rows, total, err := s.repo.CanvasActiveTaskRows(userID, projectID, 5)
	if err != nil {
		return nil, err
	}
	tasks, err := s.taskListSummaries(userID, rows, member)
	if err != nil {
		return nil, err
	}
	return &CanvasActiveTaskSummary{Total: total, Tasks: tasks}, nil
}

func (s *Service) TaskHistory(userID string, options TaskListOptions, cursor string) (*TaskHistoryPage, error) {
	if options.Limit < 1 || options.Limit > 100 {
		return nil, BadAuthRequest("任务页大小必须在 1 到 100 之间")
	}
	if options.VideoResultsOnly && (options.ActiveOnly || strings.TrimSpace(options.ProjectID) == "") {
		return nil, BadAuthRequest("找回视频需要指定画布且不能只查询进行中的任务")
	}
	if options.MediaResultsOnly && (options.ActiveOnly || options.VideoResultsOnly || options.WorkbenchKind != "" || strings.TrimSpace(options.ProjectID) == "") {
		return nil, BadAuthRequest("找回作品需要指定画布，不能与其他任务类型或状态筛选同用")
	}
	query := repository.TaskHistoryQuery{
		ProjectID: options.ProjectID, ActiveOnly: options.ActiveOnly, WorkbenchKind: options.WorkbenchKind,
		VideoResultsOnly: options.VideoResultsOnly, MediaResultsOnly: options.MediaResultsOnly, Limit: options.Limit + 1,
	}
	if cursor != "" {
		if len(cursor) > 512 {
			return nil, BadAuthRequest("任务分页游标无效")
		}
		var before repository.TaskHistoryCursor
		raw, err := base64.RawURLEncoding.DecodeString(cursor)
		if err != nil || json.Unmarshal(raw, &before) != nil || before.CreatedAt.IsZero() || strings.TrimSpace(before.ID) == "" || len(before.ID) > 36 {
			return nil, BadAuthRequest("任务分页游标无效")
		}
		query.Before = &before
	}
	rows, err := s.repo.TaskHistoryRows(userID, query)
	if err != nil {
		return nil, err
	}
	var page TaskHistoryPage
	if len(rows) > options.Limit {
		rows = rows[:options.Limit]
		last := rows[len(rows)-1]
		raw, err := json.Marshal(repository.TaskHistoryCursor{CreatedAt: last.CreatedAt, ID: last.ID})
		if err != nil {
			return nil, err
		}
		page.NextCursor = base64.RawURLEncoding.EncodeToString(raw)
	}
	page.Tasks, err = s.taskListSummaries(userID, rows, options.Member)
	if err != nil {
		return nil, err
	}
	if options.MediaResultsOnly || options.IncludeArchivedOutputs {
		if err := s.attachArchivedOutputs(userID, rows, page.Tasks, options.MediaResultsOnly); err != nil {
			return nil, err
		}
	}
	return &page, nil
}

func partialMediaCandidate(task model.Task) bool {
	return isCanvasMediaResult(task) && task.MediaRecoveryJSON != "" && (task.Status == model.TaskStatusFailed || task.Status == model.TaskStatusRunning || task.Status == model.TaskStatusQueued)
}

// 未完成的任务只使用服务端加密检查点中的已登记资源。不得依据预览、输入引用或上游 URL 推断。
func (s *Service) partialMediaOutputs(task model.Task) ([]ArchivedTaskOutput, int, error) {
	cp, err := s.decodeMediaCheckpoint(&task)
	if err != nil {
		return nil, 0, err
	}
	if "canvas_"+cp.Mode != task.Type {
		return nil, 0, nil
	}
	var out []ArchivedTaskOutput
	for index, item := range cp.Items {
		if item.ResourceID != "" {
			out = append(out, ArchivedTaskOutput{OutputIndex: index, MediaType: cp.Mode, ResourceID: item.ResourceID})
		}
	}
	return out, len(cp.Items), nil
}

func mediaOrderAllowsOriginal(task model.Task, order model.BillingOrder) bool {
	return mediaOrderAllowsDelivery(task, order, nil) && (task.MediaStage != "partial" || order.Status == model.BillingStatusSettled)
}

func (s *Service) attachArchivedOutputs(userID string, tasks []model.Task, summaries []TaskSummary, mediaOnly bool) error {
	outputs := make(map[string][]ArchivedTaskOutput)
	var taskIDs, resourceIDs, orderIDs, downloadIDs []string
	downloadable := make(map[string]bool)
	for _, task := range tasks {
		if (partialMediaCandidate(task) || !mediaOnly && task.Status == model.TaskStatusSucceeded) && task.BillingOrderID != "" {
			orderIDs = append(orderIDs, task.BillingOrderID)
		}
	}
	orders, err := s.repo.BillingOrdersByIDs(orderIDs)
	if err != nil {
		return err
	}
	for i, task := range tasks {
		task.UserID = userID
		items, count := archivedTaskOutputsWithCount(task)
		allowed := task.BillingOrderID == ""
		if order, ok := orders[task.BillingOrderID]; ok {
			allowed = mediaOrderAllowsOriginal(task, order)
		}
		if partialMediaCandidate(task) {
			if !allowed {
				continue
			}
			items, count, err = s.partialMediaOutputs(task)
			if err != nil {
				slog.Warn("任务恢复记录不可读", "taskId", task.ID)
				summaries[i].MediaStage = "checkpoint_missing"
				summaries[i].CanRecoverMedia = false
				summaries[i].PreviewURL, summaries[i].PreviewKind, summaries[i].PreviewPosterURL = "", "", ""
				continue
			}
		}
		if !mediaOnly && allowed && isCanvasMediaResult(task) {
			downloadable[task.ID] = true
			for _, item := range items {
				downloadIDs = append(downloadIDs, item.ResourceID)
			}
		}
		summaries[i].MediaOutputCount = count
		if len(items) == 0 {
			continue
		}
		outputs[task.ID] = items
		taskIDs = append(taskIDs, task.ID)
		for _, item := range items {
			resourceIDs = append(resourceIDs, item.ResourceID)
		}
	}
	assets, err := s.repo.TaskOutputAssetsForUser(userID, taskIDs, resourceIDs)
	if err != nil {
		return err
	}
	// 素材登记本身失败时，任务详情仍允许按已验证的归属下载原件。找回到画布需要正式素材。
	ready := map[string]model.Resource{}
	if !mediaOnly {
		resources, err := s.repo.ResourcesForUserIDs(userID, downloadIDs)
		if err != nil {
			return err
		}
		for _, resource := range resources {
			if resource.Status == model.ResourceStatusReady && resource.Size > 0 {
				ready[resource.ID] = resource
			}
		}
	}
	for i := range summaries {
		summary := &summaries[i]
		if mediaOnly {
			// 找回列表只能提供经权限和素材绑定校验的原文件，不返回供应商临时预览。
			summary.PreviewURL, summary.PreviewKind, summary.PreviewPosterURL = "", "", ""
		}
		for _, item := range outputs[summary.ID] {
			key := repository.TaskOutputKey{TaskID: summary.ID, ResourceID: item.ResourceID}
			resource := ready[item.ResourceID]
			// 当前素材版本变化后，仍须证明原件确实由该任务的这个输出位置写入。
			original := downloadable[summary.ID] && resource.Kind == item.MediaType && resource.UploadKey != nil && *resource.UploadKey == *mediaUploadKey(summary.ID, item.OutputIndex)
			if asset, ok := assets[key]; (ok && asset.Kind == item.MediaType) || original {
				summary.ArchivedOutputs = append(summary.ArchivedOutputs, item)
			}
		}
		// 通用预览只渲染图片和视频。音频由历史面板按归档输出单独播放。
		if len(summary.ArchivedOutputs) != 0 && summary.ArchivedOutputs[0].MediaType != "audio" {
			first := summary.ArchivedOutputs[0]
			summary.PreviewURL = workspaceResourceFileURL(userID, first.ResourceID)
			summary.PreviewKind = first.MediaType
			if first.MediaType == "image" {
				summary.PreviewPosterURL = summary.PreviewURL
			}
		}
	}
	return nil
}
