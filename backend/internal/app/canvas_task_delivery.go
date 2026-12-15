package app

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/canvas"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func isCanvasGenerationType(taskType string) bool {
	return taskType == "canvas_image" || taskType == "canvas_video" || taskType == "canvas_audio" || taskType == "canvas_text"
}

func isCanvasGeneration(task model.Task) bool {
	return task.ProjectID != "" && task.WorkbenchKind == "" && task.AgentRunID == "" && task.CreationSubmissionID == nil && isCanvasGenerationType(task.Type)
}

func isCanvasMediaResult(task model.Task) bool {
	return task.Type != "canvas_text" && isCanvasGeneration(task)
}

func newCanvasTaskDelivery(task model.Task) *model.CanvasTaskDelivery {
	if !isCanvasGeneration(task) || task.UserID == "" || task.ID == "" || task.CompletedAt == nil {
		return nil
	}
	m := canvasSubmissionFromInput(task.InputJSON)
	if !m.canDeliver(task.Type) || (task.Type != "canvas_text" && len(archivedTaskOutputs(task)) == 0) {
		return nil
	}
	return &model.CanvasTaskDelivery{
		TaskID: task.ID, UserID: task.UserID, CanvasID: task.ProjectID, NodeID: m.NodeID,
		State: model.CanvasDeliveryPending, NextAttemptAt: *task.CompletedAt,
	}
}

func (s *Service) scanCanvasTaskDeliveries(ctx context.Context, now time.Time) error {
	repo := s.repo.WithContext(ctx)
	jobs, err := repo.DueCanvasTaskDeliveries(now, 32)
	if err != nil {
		return err
	}
	// 同一画布按顺序处理，避免同批子节点相互冲突。不同画布并发上限为四。
	groups := make(map[string][]model.CanvasTaskDelivery)
	for _, job := range jobs {
		key := job.UserID + "\x00" + job.CanvasID
		groups[key] = append(groups[key], job)
	}
	var workers sync.WaitGroup
	slots := make(chan struct{}, 4)
	failures := make(chan error, len(groups))
	for _, group := range groups {
		slots <- struct{}{}
		workers.Add(1)
		go func() {
			defer workers.Done()
			defer func() { <-slots }()
			if err := s.deliverCanvasGroup(ctx, repo, group, now); err != nil {
				failures <- err
			}
		}()
	}
	workers.Wait()
	close(failures)
	var result error
	for err := range failures {
		result = errors.Join(result, err)
	}
	return result
}

func (s *Service) deliverCanvasGroup(ctx context.Context, repo *repository.Repository, jobs []model.CanvasTaskDelivery, now time.Time) error {
	for _, job := range jobs {
		if ctx.Err() != nil || s.IsDraining() {
			return ctx.Err()
		}
		claimTime := time.Now()
		if claimTime.Before(now) {
			claimTime = now
		}
		claimed, err := repo.ClaimCanvasTaskDelivery(&job, claimTime, claimTime.Add(2*time.Minute))
		if err != nil {
			return err
		}
		if !claimed {
			continue
		}
		attempt, cancel := context.WithTimeout(ctx, time.Minute)
		revision, reason, writeErr := s.deliverCanvasTask(repo.WithContext(attempt), job)
		cancel()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		job.Reason, job.Revision = reason, revision
		switch {
		case writeErr == nil && reason == "":
			job.State = model.CanvasDeliveryConfirmed
		case permanentCanvasFailure(reason, writeErr):
			job.State = model.CanvasDeliveryRecoverable
		case writeErr != nil || (reason == "binding_pending" && job.Attempts < 5):
			// 基础设施故障、编辑租约和只读状态解除后继续投递，始终复用原件。
			delay := min(5*time.Second<<min(job.Attempts-1, 10), time.Hour)
			job.NextAttemptAt = claimTime.Add(delay)
		case reason == "output_unavailable" || reason == "task_missing":
			job.State = model.CanvasDeliveryUnavailable
		default:
			job.State = model.CanvasDeliveryRecoverable
		}
		if err := repo.FinishCanvasTaskDelivery(job); err != nil {
			return err
		}
		if (job.State == model.CanvasDeliveryPending && job.Attempts == 5) || job.State == model.CanvasDeliveryUnavailable {
			if err := s.log(job.UserID, job.TaskID, "warn", "画布交付需关注", job.State+"/"+job.Reason); err != nil {
				log.Printf("canvas delivery warning task=%s error_type=%T", job.TaskID, err)
			}
		}
		if writeErr != nil || job.State == model.CanvasDeliveryRecoverable || job.State == model.CanvasDeliveryUnavailable {
			log.Printf("canvas delivery task=%s state=%s reason=%s attempt=%d error_type=%T", job.TaskID, job.State, job.Reason, job.Attempts, writeErr)
		}
	}
	return nil
}

func permanentCanvasFailure(reason string, err error) bool {
	if err == nil {
		return false
	}
	if reason == "canvas_invalid" || reason == "batch_invalid" {
		return true
	}
	var appErr *AppError
	if reason == "membership" {
		return errors.Is(err, repository.ErrTeamWalletForbidden) || errors.Is(err, gorm.ErrRecordNotFound) || (errors.As(err, &appErr) && appErr.Status == 403)
	}
	// 租约、订阅只读、配额和版本冲突均可解除。
	return reason == "canvas_write" && errors.As(err, &appErr) && (appErr.Status == 400 || appErr.Status == 422)
}

type canvasDeliveryOutput struct {
	resource model.Resource
	assetID  string
	preview  *taskVideoPreview
	text     string
	waveform []float64
}

func (s *Service) deliverCanvasTask(repo *repository.Repository, job model.CanvasTaskDelivery) (int64, string, error) {
	task, err := repo.TaskForUser(job.UserID, job.TaskID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, "task_missing", nil
	}
	if err != nil {
		return 0, "task_read", err
	}
	current := newCanvasTaskDelivery(*task)
	if current == nil || current.CanvasID != job.CanvasID || current.NodeID != job.NodeID {
		return 0, "task_changed", nil
	}
	actor := job.UserID
	if _, team := model.TeamIDFromContentKey(job.UserID); team {
		order, err := s.mediaRecoveryOrder(task)
		if err != nil {
			return 0, "membership", err
		}
		actor = order.UserID
	}
	project, err := repo.CanvasProjectForUser(job.UserID, job.CanvasID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0, "canvas_missing", nil
	}
	if err != nil {
		return 0, "canvas_read", err
	}
	if project.ProjectID != "" {
		parent, err := repo.ProjectForUser(job.UserID, project.ProjectID)
		if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && parent.Status == model.ProjectStatusArchived) {
			return 0, "project_inactive", nil
		}
		if err != nil {
			return 0, "project_access", err
		}
	}
	outputs, err := canvasDeliveryOutputs(repo, *task)
	if err != nil {
		return 0, "asset_read", err
	}
	if len(outputs) == 0 {
		return 0, "output_unavailable", nil
	}
	ops, reason, err := canvasDeliveryOperations(*project, job.NodeID, *task, outputs)
	if err != nil || reason != "" {
		return 0, reason, err
	}
	if len(ops) == 0 {
		return project.Revision, "", nil
	}
	// 后台没有 HTTP 只读守卫，写回前按原提交账号执行相同检查。
	if err := s.RequireStorageWritable(actor); err != nil {
		return 0, "storage_access", err
	}
	// 使用普通画布操作，保留资源归属、配额、编辑租约、并发基线和提交回执校验。
	req := canvas.CanvasOperationsRequest{BaseRevision: &project.Revision, Operations: ops}
	req.MutationID = "delivery:" + task.ID + ":" + canvas.CanvasOperationsDigest(req)
	if _, err := canvas.New(repo, canvasHost{svc: s}).ApplyUserCanvasOperations(job.UserID, job.CanvasID, req); err != nil {
		return 0, "canvas_write", err
	}
	saved, err := repo.CanvasProjectForUser(job.UserID, job.CanvasID)
	if err != nil {
		return 0, "canvas_readback", err
	}
	if !canvasDeliveryConfirmed(saved.PayloadJSON, job.NodeID, *task, outputs) {
		return 0, "binding_changed", nil
	}
	return saved.Revision, "", nil
}

func canvasDeliveryOutputs(repo *repository.Repository, task model.Task) ([]canvasDeliveryOutput, error) {
	if task.Type == "canvas_text" {
		var result struct {
			Text    string `json:"text"`
			AssetID string `json:"assetId"`
		}
		if json.Unmarshal([]byte(task.ResultJSON), &result) != nil || strings.TrimSpace(result.Text) == "" || result.AssetID != generationMediaAssetID(task.ID, 0) {
			return nil, nil
		}
		return []canvasDeliveryOutput{{text: result.Text, assetID: result.AssetID}}, nil
	}
	archived, total := archivedTaskOutputsWithCount(task)
	if total != len(archived) || total == 0 {
		return nil, nil
	}
	ids := make([]string, len(archived))
	for i, output := range archived {
		if output.OutputIndex != i {
			return nil, nil
		}
		ids[i] = output.ResourceID
	}
	assets, err := repo.TaskOutputAssetsForUser(task.UserID, []string{task.ID}, ids)
	if err != nil {
		return nil, err
	}
	for _, output := range archived {
		if output.PosterResourceID != "" {
			ids = append(ids, output.PosterResourceID)
		}
	}
	resources, err := repo.ResourcesForUserIDs(task.UserID, ids)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]model.Resource, len(resources))
	for _, resource := range resources {
		byID[resource.ID] = resource
	}
	outputs := make([]canvasDeliveryOutput, len(archived))
	var audio struct {
		Audios []struct{ Waveform []float64 } `json:"audios"`
	}
	if task.Type == "canvas_audio" {
		if err := json.Unmarshal([]byte(task.ResultJSON), &audio); err != nil {
			return nil, err
		}
	}
	for i, output := range archived {
		asset := assets[repository.TaskOutputKey{TaskID: task.ID, ResourceID: output.ResourceID}]
		resource := byID[output.ResourceID]
		if asset.ID == "" || asset.Kind != output.MediaType || resource.Kind != output.MediaType || resource.Status != model.ResourceStatusReady || resource.Size <= 0 {
			return nil, nil
		}
		outputs[i] = canvasDeliveryOutput{resource: resource, assetID: asset.ID}
		if i < len(audio.Audios) {
			outputs[i].waveform = audio.Audios[i].Waveform
		}
		// 封面随原件批量校验，缺失或与本视频不匹配时交给画布按需补齐。
		poster, ok := byID[output.PosterResourceID]
		if !ok || poster.Status != model.ResourceStatusReady || poster.Kind != "image" || poster.MimeType != "image/jpeg" || poster.UploadKey == nil {
			continue
		}
		if *poster.UploadKey == *normalizedResourceUploadKey([]string{videoPosterIdentity(resource.ID)}) {
			outputs[i].preview = videoPreviewMetadata(&poster)
		}
	}
	return outputs, nil
}
