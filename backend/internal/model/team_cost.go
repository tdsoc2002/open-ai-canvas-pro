package model

import "strings"

// 任务的 project_id 可在删除画布时清空，订单保留计费时的归属。
type TeamCostAttribution struct {
	CanvasCreationID string           `gorm:"size:36;not null;default:'';index:idx_order_canvas_creation"`
	CanvasTarget     *CanvasTargetRef `gorm:"-"`
	TeamSource       string           `gorm:"size:16;not null;default:''"`
	TeamCanvasID     string           `gorm:"size:80;not null;default:'';index:idx_team_cost_canvas,priority:2"`
	TeamCanvasTitle  string           `gorm:"size:240;not null;default:''"`
	TeamNodeID       string           `gorm:"type:text;not null;default:''"`
	TeamShotID       string           `gorm:"type:text;not null;default:''"`
	TeamShotTitle    string           `gorm:"type:text;not null;default:''"`
}

func TeamOrderAttribution(canvasID, title string, metadata map[string]any) TeamCostAttribution {
	if canvasID == "" {
		return TeamCostAttribution{TeamSource: "create"}
	}
	value := func(keys ...string) string {
		for _, key := range keys {
			if s, ok := metadata[key].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
		return ""
	}
	return TeamCostAttribution{
		TeamSource: "canvas", TeamCanvasID: canvasID, TeamCanvasTitle: title,
		TeamNodeID: value("nodeId"), TeamShotID: value("billingShotId", "sourceNodeId", "nodeId"),
		TeamShotTitle: value("billingShotTitle", "assetTitle"),
	}
}
