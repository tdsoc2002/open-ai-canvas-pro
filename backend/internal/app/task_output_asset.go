package app

import (
	"encoding/json"
	"errors"
	"strings"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

// TaskOutputAsset 返回已保存结果对应的原素材，历史手动入库不需要重新登记资源或推算序号。
func (s *Service) TaskOutputAsset(userID, taskID, resourceID string) (json.RawMessage, error) {
	resourceID = strings.TrimSpace(resourceID)
	if resourceID == "" {
		return nil, BadAuthRequest("请选择已保存的生成资源")
	}
	task, err := s.repo.TaskForUser(userID, taskID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("任务不存在")
	}
	if err != nil {
		return nil, err
	}
	if task.Status != model.TaskStatusSucceeded && !partialMediaCandidate(*task) {
		return nil, BadAuthRequest("生成任务尚未成功")
	}
	resource, err := s.repo.ResourceForUser(userID, resourceID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("生成资源不存在")
	}
	if err != nil {
		return nil, err
	}
	if resource.Status != model.ResourceStatusReady {
		return nil, BadAuthRequest("生成资源尚未保存完成")
	}
	var result any
	if partialMediaCandidate(*task) {
		summaries := []TaskSummary{{ID: task.ID, Status: task.Status}}
		if err := s.attachArchivedOutputs(userID, []model.Task{*task}, summaries, true); err != nil {
			return nil, err
		}
		found := false
		for _, output := range summaries[0].ArchivedOutputs {
			if output.ResourceID == resource.ID {
				found = true
				break
			}
		}
		if !found {
			return nil, NotFound("所选资源未归档")
		}
	} else if json.Unmarshal([]byte(task.ResultJSON), &result) != nil || !taskOutputContainsResource(userID, result, resource.ID) {
		return nil, NotFound("所选资源不属于该任务的生成结果")
	}
	asset, err := s.repo.TaskOutputAssetForUser(userID, task.ID, resource.ID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("未找到与所选生成资源一致的素材，无法保存")
	}
	if err != nil {
		return nil, err
	}
	return clientAssetPayload(*asset), nil
}

// ArchivedTaskOutput 保留原始输出序号，缺失的输出不占位，也不能让后续输出改号。
type ArchivedTaskOutput = model.ArchivedTaskOutput

// 历史找回允许按原始序号提供已就绪的单张图片。
func archivedTaskOutputs(task model.Task) []ArchivedTaskOutput {
	outputs, _ := archivedTaskOutputsWithCount(task)
	return outputs
}

// 只读任务的正式输出。整组交付还须检查原始数量，防止缺失末尾图片时误报完成。
func archivedTaskOutputsWithCount(task model.Task) ([]ArchivedTaskOutput, int) {
	if task.Status != model.TaskStatusSucceeded || (task.Type != "canvas_image" && task.Type != "canvas_video" && task.Type != "canvas_audio") {
		return nil, 0
	}
	var result map[string]any
	if json.Unmarshal([]byte(task.ResultJSON), &result) != nil {
		return nil, 0
	}
	kind := strings.TrimPrefix(task.Type, "canvas_")
	items, _ := result[kind+"s"].([]any)
	if len(items) == 0 && result[kind] != nil {
		items = []any{result[kind]}
	}
	var outputs []ArchivedTaskOutput
	for index, item := range items {
		if id := archivedOutputResourceID(task.UserID, item); id != "" {
			output := ArchivedTaskOutput{OutputIndex: index, MediaType: kind, ResourceID: id}
			if video, ok := item.(map[string]any); ok && kind == "video" {
				output.PosterResourceID = archivedOutputResourceID(task.UserID, video["videoPreview"])
			}
			outputs = append(outputs, output)
		}
	}
	return outputs, len(items)
}

func archivedOutputResourceID(owner string, item any) string {
	switch value := item.(type) {
	case string:
		value = strings.TrimSpace(value)
		if strings.HasPrefix(value, "resource:") {
			return canvasResourceID(value)
		}
		path, _, _ := strings.Cut(value, "?")
		path, _, _ = strings.Cut(path, "#")
		prefix, ok := strings.CutSuffix(path, "/file")
		if !ok {
			return ""
		}
		id := validCanvasResourceID(prefix[strings.LastIndexByte(prefix, '/')+1:])
		if id != "" && (path == resourceFileURL(id) || path == workspaceResourceFileURL(owner, id)) {
			return id
		}
	case map[string]any:
		for _, key := range []string{"dataUrl", "url", "resourceId", "storageKey"} {
			text, _ := value[key].(string)
			if key == "resourceId" {
				if id := validCanvasResourceID(text); id != "" {
					return id
				}
			} else if id := archivedOutputResourceID(owner, text); id != "" {
				return id
			}
		}
	}
	return ""
}

func taskOutputContainsResource(owner string, value any, resourceID string) bool {
	switch item := value.(type) {
	case string:
		return archivedOutputResourceID(owner, item) == resourceID
	case []any:
		for _, entry := range item {
			if taskOutputContainsResource(owner, entry, resourceID) {
				return true
			}
		}
	case map[string]any:
		if id, ok := item["resourceId"].(string); ok && id == resourceID {
			return true
		}
		// 只沿输出字段查找，不把输入、参考图或元数据中的资源当成生成结果。
		for _, key := range []string{"storageKey", "url", "dataUrl", "imageUrl", "videoUrl", "audioUrl", "resultUrl", "outputUrl",
			"image", "images", "video", "videos", "audio", "audios", "artifact", "artifacts", "artifactRef", "result", "results", "output", "outputs", "media"} {
			if taskOutputContainsResource(owner, item[key], resourceID) {
				return true
			}
		}
	}
	return false
}
