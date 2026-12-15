package app

import (
	"context"
	"slices"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type TeamCostQuery struct {
	TimeBasis     string   `form:"timeBasis"`
	SpaceID       string   `form:"spaceId"`
	FolderID      string   `form:"folderId"`
	NoFolder      bool     `form:"noFolder"`
	NoShot        bool     `form:"noShot"`
	From          string   `form:"from"`
	To            string   `form:"to"`
	View          string   `form:"view"`
	UserID        string   `form:"userId"`
	CanvasID      string   `form:"canvasId"`
	ShotID        string   `form:"shotId"`
	Model         string   `form:"model"`
	Capability    string   `form:"capability"`
	Status        string   `form:"status"`
	Source        string   `form:"source"`
	IncludeGroups bool     `form:"includeGroups"`
	CanvasIDs     []string `form:"canvasIds"`
}

type TeamCostReport struct {
	Summary repository.TeamCostTotals  `json:"summary"`
	Groups  []repository.TeamCostGroup `json:"groups"`
	Orders  []repository.TeamCostOrder `json:"orders"`
}

func (s *Service) teamCostFilter(actor, team string, q TeamCostQuery) (repository.TeamCostFilter, error) {
	f := repository.TeamCostFilter{TeamIDs: []string{team}, View: q.View, CanvasID: q.CanvasID, ShotID: q.ShotID, UserID: q.UserID, Model: q.Model, Capability: q.Capability, Source: q.Source, Status: q.Status}
	member, err := s.requireTeamMember(actor, team, teamContent)
	if err != nil {
		return f, err
	}
	if !member.ManagesBudget() {
		if q.UserID != "" && q.UserID != actor {
			return f, teamError(403, "team_owner_required", "仅公司所有者或组长可查看其他成员的消费")
		}
		f.UserID = actor
	}
	if q.IncludeGroups {
		if member.Role != model.TeamOwner {
			return f, teamError(403, "team_owner_required", "仅公司所有者可汇总各小组的消费")
		}
		spaces, err := s.repo.ChildTeams(team)
		if err != nil {
			return f, err
		}
		for _, space := range spaces {
			f.TeamIDs = append(f.TeamIDs, space.ID)
		}
	}
	if q.SpaceID != "" {
		if !slices.Contains(f.TeamIDs, q.SpaceID) {
			return f, teamError(403, "team_access_denied", "无权查看指定空间的消费")
		}
		f.TeamIDs = []string{q.SpaceID}
	}
	if (q.NoFolder && q.FolderID != "") || (q.NoShot && q.ShotID != "") {
		return f, BadAuthRequest("文件夹或镜头筛选条件冲突")
	}
	f.FolderID, f.NoFolder, f.NoShot = q.FolderID, q.NoFolder, q.NoShot
	switch q.TimeBasis {
	case "", "booked":
	case "created":
		f.ByCreation = true
	default:
		return f, BadAuthRequest("记账时间口径无效")
	}
	switch q.View {
	case "cards":
		if len(q.CanvasIDs) == 0 || len(q.CanvasIDs) > 200 || q.IncludeGroups {
			return f, BadAuthRequest("请选择当前空间的画布")
		}
		f.CanvasIDs = q.CanvasIDs
	case "orders", "members", "models", "canvases", "shots", "matrix", "folders", "days":
	default:
		return f, BadAuthRequest("请选择统计维度")
	}
	if q.From != "" || q.To != "" {
		start, e1 := time.ParseInLocation(time.DateOnly, q.From, consumptionReportLocation)
		end, e2 := time.ParseInLocation(time.DateOnly, q.To, consumptionReportLocation)
		if e1 != nil || e2 != nil || start.Year() < 1 || end.Before(start) {
			return f, BadAuthRequest("请选择有效的起止日期")
		}
		f.From, f.Until = start, end.AddDate(0, 0, 1)
	}
	if f.ShotID != "" && f.CanvasID == "" {
		return f, BadAuthRequest("请选择镜头所属的画布")
	}
	switch f.Status {
	case "", "settled", "refunded", "running", "uncertain", "reserved":
	default:
		return f, BadAuthRequest("无效的结算状态")
	}
	switch f.Capability {
	case "", "image", "video", "text", "audio":
	default:
		return f, BadAuthRequest("无效的生成类型")
	}
	switch f.Source {
	case "", "create", "canvas", "unknown":
	default:
		return f, BadAuthRequest("无效的订单来源")
	}
	return f, nil
}

func (s *Service) TeamConsumption(ctx context.Context, actor, team string, q TeamCostQuery, page, limit int) (*TeamCostReport, error) {
	f, err := s.teamCostFilter(actor, team, q)
	if err != nil {
		return nil, err
	}
	report := &TeamCostReport{Groups: []repository.TeamCostGroup{}, Orders: []repository.TeamCostOrder{}}
	if f.View == "cards" {
		report.Groups, err = s.repo.TeamCostGroups(ctx, f)
		return report, err
	}
	err = s.repo.ReadTeamCostSnapshot(ctx, func(tx *repository.Repository) error {
		totals, err := tx.TeamCostSummary(ctx, f)
		if err != nil {
			return err
		}
		report.Summary = totals
		if f.View == "orders" {
			page, limit = normalizeAdminPage(page, limit)
			return tx.ReadTeamCostOrders(ctx, f, (page-1)*limit, limit, func(o repository.TeamCostOrder) error {
				report.Orders = append(report.Orders, o)
				return nil
			})
		}
		report.Groups, err = tx.TeamCostGroups(ctx, f)
		return err
	})
	return report, err
}

func teamCostTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.In(consumptionReportLocation).Format(time.DateTime)
}
