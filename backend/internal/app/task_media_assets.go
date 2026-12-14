package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

// A deleted canvas/project must not be resurrected by an old download worker.
func (s *Service) mediaTaskProject(task *model.Task) (string, error) {
	id := task.ProjectID
	if id == "" {
		return "", nil
	}
	independent := task.SubmissionHash != "" && isCanvasMediaResult(*task) && canvasSubmissionFromInput(task.InputJSON).ServerDelivery
	canvas, err := s.repo.CanvasProjectForUser(task.UserID, id)
	if err == nil {
		id = canvas.ProjectID
		if id == "" {
			return "", nil
		}
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return "", err
	} else if independent {
		// 已接单的作品仍属于原工作区。画布移除后只存任务原件，不恢复画布或往其他项目挂载。
		return "", nil
	}
	project, err := s.repo.ProjectForUser(task.UserID, id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		if independent {
			return "", nil
		}
		// 电商任务的 projectId 是电商项目 ID：作品只进素材库，不挂业务项目素材库。
		if _, ecommerceErr := s.repo.EcommerceProject(task.UserID, id); ecommerceErr == nil {
			return "", nil
		} else if !errors.Is(ecommerceErr, gorm.ErrRecordNotFound) {
			return "", ecommerceErr
		}
		return "", NotFound("任务所属画布或项目已不存在")
	}
	if err != nil {
		return "", err
	}
	if project.Status == model.ProjectStatusArchived {
		if independent {
			return "", nil
		}
		return "", BadAuthRequest("项目已归档，无法恢复作品")
	}
	return project.ID, nil
}

// AudioOutputDurationMs returns the measured duration of the first persisted
// audio output. A missing or unmeasured duration is returned as an error so
// per-second billing can enter review instead of silently undercharging.
func (s *Service) AudioOutputDurationMs(task model.Task) (int64, error) {
	if capabilityFromTaskType(task.Type) != "audio" {
		return 0, nil
	}
	_, ms, err := s.measuredAudioOutput(task)
	return ms, err
}

func generationMediaAssetID(taskID string, index int) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("materialize:%s:%d", taskID, index)))
	return "generation_" + hex.EncodeToString(sum[:])
}

func generationMediaAssetTitle(task model.Task, kind string, index, count int) string {
	title := ""
	context := taskClientContext(task.InputJSON)
	if context != nil {
		title = context.AssetTitle
	}
	if title == "" && (kind == "image" || kind == "video") {
		if count == 1 && context != nil {
			index = context.BatchIndex
		}
		prefix := "图片"
		if kind == "video" {
			prefix = "视频"
		}
		return fmt.Sprintf("%s%d", prefix, index+1)
	}
	if title == "" {
		title = strings.Join(strings.Fields(task.Prompt), " ")
		if runes := []rune(title); len(runes) > 48 {
			title = string(runes[:48]) + "…"
		}
	}
	if title == "" {
		title = map[string]string{"text": "生成文本", "audio": "生成音频"}[kind] + " · " + task.ID[:min(len(task.ID), 8)]
	}
	if count > 1 {
		title += fmt.Sprintf(" · %d", index+1)
	}
	return title
}

// Uses the same effect key and ID as browser materialization, so reconnecting
// the canvas cannot create a second asset for a server-delivered output.
func (s *Service) registerRecoveredMediaAssets(task model.Task) error {
	checkpoint, err := s.decodeMediaCheckpoint(&task)
	if err != nil {
		return err
	}
	if task.BillingOrderID != "" && isCanvasMediaResult(task) {
		order, err := s.repo.LockMediaOrder(task.BillingOrderID)
		if err != nil {
			return err
		}
		if !mediaOrderAllowsDelivery(task, *order, checkpoint) {
			return repository.ErrTaskStateConflict
		}
	}
	return s.registerMediaItems(task, checkpoint.Mode, checkpoint.Items)
}

// 空的序号列表表示整批完成，部分交付和补交只登记指定的原始序号。
func (s *Service) registerMediaItems(task model.Task, mode string, items []mediaCheckpointItem, indices ...int) error {
	representations, err := s.repo.AssetRepresentationsForTask(task.ID)
	if err != nil {
		return err
	}
	registered := make(map[string]bool, len(representations))
	for _, r := range representations {
		if r.AssetVersionID != "" {
			registered[r.ResourceID] = true
		}
	}
	pending := make([]int, 0, len(items))
	if len(indices) == 0 {
		for i := range items {
			if !registered[items[i].ResourceID] {
				pending = append(pending, i)
			}
		}
	} else {
		for _, i := range indices {
			if !registered[items[i].ResourceID] {
				pending = append(pending, i)
			}
		}
	}
	if len(pending) == 0 {
		return nil
	}
	projectID, err := s.mediaTaskProject(&task)
	if err != nil {
		return err
	}
	policy, err := s.RuntimePolicy()
	if err != nil {
		return err
	}
	var creator string
	if _, team := model.TeamIDFromContentKey(task.UserID); team {
		creator, err = s.taskModelActor(&task)
		if err != nil {
			return err
		}
	}
	for _, index := range pending {
		item := items[index]
		resource, err := s.repo.ResourceForUser(task.UserID, item.ResourceID)
		if err != nil {
			return err
		}
		if resource.Status != model.ResourceStatusReady || resource.Kind != mode {
			return errors.New("作品文件尚未保存完成")
		}
		effectKey := fmt.Sprintf("materialize:%s:%d", task.ID, index)
		assetID := generationMediaAssetID(task.ID, index)
		// Preserve existing user edits on replay; the deterministic key is unique.
		if _, err := s.repo.AssetForUser(task.UserID, assetID); err == nil {
			continue
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := time.Now()
		url := workspaceResourceFileURL(task.UserID, resource.ID)
		data := map[string]any{"storageKey": "resource:" + resource.ID, "mimeType": resource.MimeType, "bytes": resource.Size, "width": resource.Width, "height": resource.Height, "durationMs": resource.DurationMs}
		if mode == "image" {
			data["dataUrl"] = url
		} else {
			data["url"] = url
		}
		title := generationMediaAssetTitle(task, mode, index, len(items))
		librarySaved := task.WorkbenchKind == mode && (mode == model.WorkbenchKindImage || mode == model.WorkbenchKindVideo)
		metadata := map[string]any{"source": "generation-task", "librarySaved": librarySaved, "generationEffectKey": effectKey, "taskId": task.ID, "outputIndex": index}
		if projectID != "" {
			metadata["projectIds"] = []string{projectID}
		}
		coverURL := url
		if item.VideoPreview != nil {
			coverURL = item.VideoPreview.Content
		}
		payload, err := json.Marshal(map[string]any{"id": assetID, "kind": mode, "category": model.AssetCategoryMaterial, "status": model.AssetVersionStatusConfirmed, "source": "生成任务", "title": title, "coverUrl": coverURL, "tags": []string{"生成"}, "createdAt": now.UTC().Format(time.RFC3339Nano), "updatedAt": now.UTC().Format(time.RFC3339Nano), "data": data, "metadata": metadata})
		if err != nil {
			return err
		}
		usage, err := s.repo.UserStorageUsage(task.UserID)
		if err != nil {
			return err
		}
		if err := validateStructuredStorageQuotaWithPolicy(usage, "asset", true, int64(len(payload)), policy.Resource); err != nil {
			return err
		}
		asset := &model.Asset{ID: assetID, UserID: task.UserID, CreatedBy: creator, Kind: mode, Category: model.AssetCategoryMaterial, Status: model.AssetVersionStatusConfirmed, Title: title, PayloadJSON: string(payload), CreatedAt: now, UpdatedAt: now}
		if err := s.repo.UpsertAsset(asset); err != nil {
			return err
		}
		if projectID != "" {
			if err := s.linkAssetToProject(asset, projectID, now); err != nil {
				return err
			}
		}
	}
	return nil
}

// linkAssetToProject 把素材挂到项目素材库根目录末尾；链接已存在时 LinkProjectAsset 不做修改（幂等）。
func (s *Service) linkAssetToProject(asset *model.Asset, projectID string, now time.Time) error {
	position, err := s.repo.NextProjectAssetPosition(projectID, "")
	if err != nil {
		return err
	}
	_, err = s.repo.LinkProjectAsset(asset, nil, &model.ProjectAssetLink{ID: newID(), ProjectID: projectID, AssetID: asset.ID, Position: position, CreatedAt: now})
	return err
}
