package database

import (
	"encoding/json"
	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func migrateTeamCostAttribution(tx *gorm.DB) error {
	order := &model.BillingOrder{}
	m := tx.Migrator()
	if !m.HasTable(order) {
		return nil
	}
	for _, field := range []string{"TeamSource", "TeamCanvasID", "TeamCanvasTitle", "TeamNodeID", "TeamShotID", "TeamShotTitle"} {
		if !m.HasColumn(order, field) {
			if err := m.AddColumn(order, field); err != nil {
				return err
			}
		}
	}
	for _, index := range []string{"idx_team_cost_canvas", "idx_team_cost_settled"} {
		if !m.HasIndex(order, index) {
			if err := m.CreateIndex(order, index); err != nil {
				return err
			}
		}
	}
	if !m.HasTable(&model.Task{}) || !m.HasTable(&model.CanvasProject{}) {
		return nil
	}
	var last string
	for {
		var rows []struct{ ID, CanvasID, Title, InputJSON string }
		err := tx.Table("billing_orders AS o").
			Select("o.id, t.project_id AS canvas_id, c.title, t.input_json").
			Joins("JOIN tasks t ON t.id = o.task_id AND t.user_id = ('t:' || o.team_id)").
			Joins("LEFT JOIN canvas_projects c ON c.id = t.project_id AND c.user_id = t.user_id").
			Where("o.team_id <> '' AND o.team_source = '' AND o.id > ?", last).
			Order("o.id").Limit(100).Scan(&rows).Error
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		for _, row := range rows {
			last = row.ID
			var input struct {
				Metadata map[string]any `json:"metadata"`
			}
			if json.Unmarshal([]byte(row.InputJSON), &input) != nil {
				input.Metadata = nil
			}
			// 旧任务的空项目也可能来自已删除画布，只认明确的创作页标记。
			if row.CanvasID == "" && input.Metadata["source"] != "create-page" {
				continue
			}
			snapshot := model.TeamOrderAttribution(row.CanvasID, row.Title, input.Metadata)
			if err := tx.Model(order).Where("id = ?", row.ID).UpdateColumns(snapshot).Error; err != nil {
				return err
			}
		}
	}
}
