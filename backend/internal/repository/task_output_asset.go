package repository

import (
	"gorm.io/gorm"

	"yingce/backend/internal/model"
)

type TaskOutputKey struct {
	TaskID     string
	ResourceID string
}

func (r *Repository) TaskOutputAssetForUser(userID, taskID, resourceID string) (*model.Asset, error) {
	// 用户主动入库可以显式恢复归档素材；历史找回和自动交付不得恢复。
	assets, err := r.taskOutputAssets(userID, []string{taskID}, []string{resourceID}, true)
	if err != nil {
		return nil, err
	}
	asset, ok := assets[TaskOutputKey{TaskID: taskID, ResourceID: resourceID}]
	if !ok {
		return nil, gorm.ErrRecordNotFound
	}
	return &asset, nil
}

// TaskOutputAssetsForUser 按任务与原始资源成对读取当前可交付素材，调用方只使用任务输出声明的组合。
func (r *Repository) TaskOutputAssetsForUser(userID string, taskIDs, resourceIDs []string) (map[TaskOutputKey]model.Asset, error) {
	return r.taskOutputAssets(userID, taskIDs, resourceIDs, false)
}

func (r *Repository) taskOutputAssets(userID string, taskIDs, resourceIDs []string, includeArchived bool) (map[TaskOutputKey]model.Asset, error) {
	if len(taskIDs) == 0 || len(resourceIDs) == 0 {
		return nil, nil
	}
	fields := `CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.data.storageKey') END AS storage_key,
		CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.metadata.taskId') END AS source_task_id`
	if r.db.Dialector.Name() == "postgres" {
		fields = `CASE WHEN pg_input_is_valid(payload_json, 'jsonb') THEN payload_json::jsonb #>> '{data,storageKey}' END AS storage_key,
			CASE WHEN pg_input_is_valid(payload_json, 'jsonb') THEN payload_json::jsonb #>> '{metadata,taskId}' END AS source_task_id`
	}
	assets := r.db.Model(&model.Asset{}).Select("assets.*, "+fields).Where("user_id = ?", userID)
	versions := r.db.Table("asset_versions AS v").
		Select("v.asset_id, v.id AS version_id, v.status AS version_status, p.task_id, p.resource_id").
		Joins("JOIN asset_representations AS p ON p.asset_version_id = v.id").
		Where("p.task_id IN ?", taskIDs)
	var rows []struct {
		model.Asset
		ResourceID    string
		SourceTaskID  string
		VersionTaskID string
		VersionID     string
		VersionStatus model.AssetVersionStatus
	}
	// 批量校验资源归属和当前文件。版本表现仅证明任务关联，不能替换素材当前文件。
	err := r.db.Table("(?) AS a", assets).
		Select("a.*, f.id AS resource_id, links.task_id AS version_task_id, links.version_id, links.version_status").
		Joins("JOIN resources AS f ON f.user_id = a.user_id AND f.kind = a.kind AND a.storage_key = 'resource:' || f.id").
		Joins("LEFT JOIN (?) AS links ON links.asset_id = a.id AND links.resource_id = f.id", versions).
		Where("f.status = ? AND f.id IN ?", model.ResourceStatusReady, resourceIDs).
		Where("a.source_task_id IN ? OR links.task_id IS NOT NULL", taskIDs).
		Scan(&rows).Error
	if err != nil {
		return nil, err
	}

	// 同一优先级匹配多个素材时不猜；版本证明强于可编辑的元数据。
	result := make(map[TaskOutputKey]model.Asset)
	represented := make(map[TaskOutputKey]bool)
	ambiguous := make(map[TaskOutputKey]bool)
	requested := make(map[string]bool, len(taskIDs))
	for _, id := range taskIDs {
		requested[id] = true
	}
	for _, row := range rows {
		for _, taskID := range []string{row.SourceTaskID, row.VersionTaskID} {
			if taskID == "" || !requested[taskID] {
				continue
			}
			key := TaskOutputKey{TaskID: taskID, ResourceID: row.ResourceID}
			version := taskID == row.VersionTaskID
			if represented[key] && !version {
				continue
			}
			if previous, ok := result[key]; ok && represented[key] == version && previous.ID != row.ID {
				ambiguous[key] = true
				continue
			}
			if version && !represented[key] {
				delete(ambiguous, key)
				represented[key] = true
			}
			if version && (row.VersionStatus == model.AssetVersionStatusArchived || (row.PrimaryVersionID != "" && row.PrimaryVersionID != row.VersionID)) {
				ambiguous[key] = true
			}
			result[key] = row.Asset
		}
	}
	for key, asset := range result {
		if ambiguous[key] || (!includeArchived && asset.Status == model.AssetVersionStatusArchived) {
			delete(result, key)
		}
	}
	return result, nil
}
