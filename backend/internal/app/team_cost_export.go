package app

import (
	"bytes"
	"context"
	"encoding/csv"
	"strconv"
	"time"

	"yingce/backend/internal/repository"
)

// 共享导出字段和数值精度。CSV 文本在写入时做公式转义，Excel 用显式字符串单元格保留原值。
type costCell struct {
	value string
	kind  int
}

const (
	costLabel = iota
	costID
	costCount
	costPoints
	costInput
	costFormula
)

func labelCell(v string) costCell { return costCell{v, costLabel} }
func idCell(v string) costCell    { return costCell{v, costID} }
func countCell(v int64) costCell  { return costCell{strconv.FormatInt(v, 10), costCount} }
func pointsCell(v int64) costCell { return costCell{paymentDecimal(v, 6, false), costPoints} }
func avgCell(v, n int64) costCell {
	if n == 0 {
		return costCell{}
	}
	micro := v / n
	if 2*(v%n) >= n {
		micro++
	}
	return pointsCell(micro)
}

var costStatusLabels = map[string]string{"settled": "已结算", "refunded": "已退回", "running": "生成中", "reserved": "已冻结", "uncertain": "待核对"}
var costCapabilityLabels = map[string]string{"image": "图片", "video": "视频", "text": "文本", "audio": "音频"}
var costTaskLabels = map[string]string{"succeeded": "成功", "failed": "失败", "cancelled": "已取消", "queued": "排队中", "running": "生成中"}

func costLabelFor(labels map[string]string, key string) string {
	if v, ok := labels[key]; ok {
		return v
	}
	return key
}

var orderCostColumns = []string{
	"记账时间（东八区）", "团队", "成员", "画布（下单时）", "镜头 / 节点", "类型", "模型", "结算状态", "实扣积分", "仍冻结积分", "预冻结积分", "退回积分", "抽卡次数",
	"下单时间（东八区）", "结算时间（东八区）", "退回时间（东八区）", "任务状态", "当前文件夹", "订单ID", "任务ID", "画布ID", "归集ID", "输出节点ID", "用户ID", "成员关系ID", "团队ID",
}

func costOrderRow(o repository.TeamCostOrder) []costCell {
	var booked *time.Time
	switch o.Status {
	case "settled":
		booked = o.SettledAt
	case "refunded":
		booked = o.RefundedAt
	default:
		booked = &o.CreatedAt
	}
	var draws int64
	if o.Capability == "image" || o.Capability == "video" {
		draws = 1
	}
	return []costCell{
		labelCell(teamCostTime(booked)), labelCell(o.TeamName), labelCell(o.Member), labelCell(o.Canvas), labelCell(o.Shot), labelCell(costLabelFor(costCapabilityLabels, o.Capability)), labelCell(o.Model), labelCell(costLabelFor(costStatusLabels, o.Status)),
		pointsCell(o.Charged), pointsCell(o.Held), pointsCell(o.Reserved), pointsCell(o.Released), countCell(draws),
		labelCell(teamCostTime(&o.CreatedAt)), labelCell(teamCostTime(o.SettledAt)), labelCell(teamCostTime(o.RefundedAt)), labelCell(costLabelFor(costTaskLabels, o.TaskStatus)), labelCell(o.Folder),
		idCell(o.ID), idCell(o.TaskID), idCell(o.CanvasID), idCell(o.ShotID), idCell(o.NodeID), idCell(o.UserID), idCell(o.MembershipID), idCell(o.TeamID),
	}
}

var costGroupColumns = map[string][]string{
	"canvases": {"团队", "画布", "画布ID", "团队ID"},
	"shots":    {"团队", "画布", "镜头 / 发起节点", "归集ID", "画布ID", "团队ID"},
	"matrix":   {"团队", "画布", "成员", "用户ID", "画布ID", "团队ID"},
	"members":  {"成员", "用户ID"},
	"models":   {"模型"},
	"folders":  {"团队", "当前文件夹", "文件夹ID", "团队ID"},
	"days":     {"日期"},
}
var costMetricColumns = []string{"实扣积分", "仍冻结积分", "图片抽数", "视频抽数", "抽卡次数", "已结算抽卡", "每抽实扣", "图片积分", "视频积分", "文本积分", "音频积分", "订单数", "全退单数", "在途单数", "预冻结积分", "退回积分", "已结算图片均价", "已结算视频均价"}

func costGroupRow(view string, r repository.TeamCostGroup) []costCell {
	var cells []costCell
	switch view {
	case "canvases":
		cells = []costCell{labelCell(r.TeamName), labelCell(r.Canvas), idCell(r.CanvasID), idCell(r.TeamID)}
	case "shots":
		title := r.Shot
		if r.ShotID == "" {
			title = "未关联镜头"
		} else if title == "" {
			title = r.ShotID
		}
		cells = []costCell{labelCell(r.TeamName), labelCell(r.Canvas), labelCell(title), idCell(r.ShotID), idCell(r.CanvasID), idCell(r.TeamID)}
	case "members":
		cells = []costCell{labelCell(r.Member), idCell(r.UserID)}
	case "matrix":
		cells = []costCell{labelCell(r.TeamName), labelCell(r.Canvas), labelCell(r.Member), idCell(r.UserID), idCell(r.CanvasID), idCell(r.TeamID)}
	case "models":
		cells = []costCell{labelCell(r.Model)}
	case "folders":
		cells = []costCell{labelCell(r.TeamName), labelCell(r.Folder), idCell(r.FolderID), idCell(r.TeamID)}
	case "days":
		cells = []costCell{labelCell(r.Day)}
	}
	return append(cells,
		pointsCell(r.Charged), pointsCell(r.Held), countCell(r.ImageDraws), countCell(r.VideoDraws), countCell(r.Draws), countCell(r.SettledDraws), avgCell(r.Images+r.Videos, r.Draws),
		pointsCell(r.Images), pointsCell(r.Videos), pointsCell(r.Texts), pointsCell(r.Audios), countCell(r.Orders), countCell(r.Refunds), countCell(r.Pending), pointsCell(r.Reserved), pointsCell(r.Released),
		avgCell(r.Images, r.SettledImages), avgCell(r.Videos, r.SettledVideos))
}

func (s *Service) TeamConsumptionCSV(ctx context.Context, actor, team string, q TeamCostQuery) ([]byte, error) {
	f, err := s.teamCostFilter(actor, team, q)
	if err != nil {
		return nil, err
	}
	if f.View == "cards" {
		return nil, BadAuthRequest("请选择导出维度")
	}
	var buf bytes.Buffer
	buf.WriteString("\uFEFF")
	w := csv.NewWriter(&buf)
	w.UseCRLF = true
	write := func(cells []costCell) error {
		row := make([]string, len(cells))
		for i, c := range cells {
			value := c.value
			if c.kind == costID {
				value = paymentCSVIdentifier(value)
			}
			row[i] = paymentCSVText(value)
		}
		return w.Write(row)
	}
	if f.View == "orders" {
		if err := w.Write(orderCostColumns); err != nil {
			return nil, err
		}
		err = s.repo.ReadTeamCostOrders(ctx, f, 0, 0, func(o repository.TeamCostOrder) error { return write(costOrderRow(o)) })
		if err != nil {
			return nil, err
		}
	} else {
		if err := w.Write(append(costGroupColumns[f.View], costMetricColumns...)); err != nil {
			return nil, err
		}
		groups, err := s.repo.TeamCostGroups(ctx, f)
		if err != nil {
			return nil, err
		}
		for _, g := range groups {
			if err := write(costGroupRow(f.View, g)); err != nil {
				return nil, err
			}
		}
	}
	w.Flush()
	return buf.Bytes(), w.Error()
}
