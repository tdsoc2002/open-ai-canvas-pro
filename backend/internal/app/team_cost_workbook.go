package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"yingce/backend/internal/repository"
)

// “记账说明”B16 是可选的统一采购成本。金额只在工作簿中试算，保持与积分账本分离。
func costMoney(column string, row int) costCell {
	const rate = "'记账说明'!$B$16"
	return costCell{fmt.Sprintf(`IF(AND(ISNUMBER(%[1]s),%[1]s>=0,ISNUMBER(%[2]s%[3]d)),ROUND(%[2]s%[3]d*%[1]s,6),"")`, rate, column, row), costFormula}
}

func (s *Service) TeamConsumptionWorkbook(ctx context.Context, actor, team string, q TeamCostQuery) ([]byte, error) {
	q.View = "orders"
	f, err := s.teamCostFilter(actor, team, q)
	if err != nil {
		return nil, err
	}
	var book costWorkbook
	err = s.repo.ReadTeamCostSnapshot(ctx, func(tx *repository.Repository) error {
		totals, err := tx.TeamCostSummary(ctx, f)
		if err != nil {
			return err
		}
		if err := book.costSummary(f, totals); err != nil {
			return err
		}
		for _, tab := range []struct{ view, name string }{
			{"canvases", "画布汇总"}, {"shots", "镜头成本"}, {"members", "成员汇总"}, {"matrix", "成员分摊"}, {"models", "模型消费"},
		} {
			f.View = tab.view
			groups, err := tx.TeamCostGroups(ctx, f)
			if err != nil {
				return err
			}
			columns := append(costGroupColumns[tab.view], costMetricColumns...)
			chargedColumn := costColumnName(len(costGroupColumns[tab.view]) + 1)
			err = book.sheet(tab.name, append(columns, "实扣折算（元）"), func(sheet *costSheet) error {
				for _, g := range groups {
					if err := sheet.row(append(costGroupRow(tab.view, g), costMoney(chargedColumn, sheet.rows+1))...); err != nil {
						return err
					}
				}
				return nil
			})
			if err != nil {
				return err
			}
			if tab.view == "shots" {
				if err := book.costPlan(groups); err != nil {
					return err
				}
			}
		}
		f.View = "orders"
		return book.sheet("订单明细", append(orderCostColumns, "实扣折算（元）"), func(sheet *costSheet) error {
			return tx.ReadTeamCostOrders(ctx, f, 0, 0, func(o repository.TeamCostOrder) error {
				return sheet.row(append(costOrderRow(o), costMoney("I", sheet.rows+1))...)
			})
		})
	})
	if err != nil {
		return nil, err
	}
	return book.finish()
}

func (b *costWorkbook) costSummary(f repository.TeamCostFilter, t repository.TeamCostTotals) error {
	period := "全部时间"
	if !f.From.IsZero() {
		period = f.From.Format(time.DateOnly) + " 至 " + f.Until.AddDate(0, 0, -1).Format(time.DateOnly)
	}
	basis, note := "按记账日", "已结算按结算日，全退按退回日，在途按下单日。"
	if f.ByCreation {
		basis, note = "按下单日", "筛选在此期间提交的订单，展示导出时已知的结算结果，可能包含跨期扣费。"
	}
	now := time.Now()
	return b.sheet("记账说明", []string{"项目账单", "数值 / 范围", "口径与使用说明"}, func(sheet *costSheet) error {
		rows := [][]costCell{
			{labelCell("统计期间"), labelCell(period), labelCell("东八区自然日，含首尾日期。所有工作表共用相同筛选范围。")},
			{labelCell("时间口径"), labelCell(basis), labelCell(note)},
			{labelCell("导出时间"), labelCell(teamCostTime(&now)), labelCell("积分按六位小数记账。所有工作表是同一批订单的不同汇总，不能跨表累加。")},
			{labelCell("实扣积分"), pointsCell(t.Charged), labelCell("以实际结算金额为准，已扣除退差。未包含资金划拨和额度回收。")},
			{labelCell("仍冻结积分"), pointsCell(t.Held), labelCell("在途或待核对的预留款，未计入实扣。")},
			{labelCell("退回积分"), pointsCell(t.Released), labelCell("含结算退差与全额退回，不能再次冲减实扣。")},
			{labelCell("预冻结积分"), pointsCell(t.Reserved), labelCell("下单预留金额，可与实扣、仍冻结、退回之和核对。")},
			{labelCell("订单总数"), countCell(t.Orders), labelCell("订单明细每单一行。任务重放不会新增订单。")},
			{labelCell("图片抽数"), countCell(t.ImageDraws), labelCell("每个图片订单记一次。一次点击拆出多个订单时分开计数。")},
			{labelCell("视频抽数"), countCell(t.VideoDraws), labelCell("每个视频订单记一次。全退和在途保留抽数。")},
			{labelCell("已结算抽卡"), countCell(t.SettledDraws), labelCell("不等于最终采用的作品数。文本和音频按费用入账，不计入抽卡次数。")},
			{labelCell("抽卡试算"), labelCell("编辑黄色单元格"), labelCell("单价预填同镜头、同类型的已结算均价，可覆盖。复制试算表最后的空白行可规划新镜头。")},
			{labelCell("预计总占用"), labelCell("实扣 + 冻结 + 预计新增"), labelCell("仅对当前筛选范围试算，整项目规划请先选择全部时间。未关联镜头的费用见镜头成本表。")},
			{labelCell("空间 ID"), labelCell(strings.Join(f.TeamIDs, "、")), labelCell("项目和镜头按 ID 区分。订单保留下单时名称，汇总尽量采用当前画布名。")},
			{labelCell("每积分成本（元）"), costCell{"", costInput}, labelCell("选填。可按实际采购金额 ÷ 获得积分填写。全表按同一单价估算，留空不折算。")},
			{labelCell("实扣折算（元）"), costMoney("B", 5), labelCell("仅用于内部成本估算，不代表实际支付流水。")},
			{labelCell("总预算（积分）"), costCell{"", costInput}, labelCell("选填。项目预算请先在消费分析选择单个画布和全部时间，再导出。")},
			{labelCell("预计新增（积分）"), costCell{`IF(COUNTIF('抽卡试算'!L:L,"请*")>0,"请检查试算",ROUND(SUM('抽卡试算'!L:L),6))`, costFormula}, labelCell("包括所有镜头的补拍计划。若缺少单价或输入有误，请检查抽卡试算表。")},
			{labelCell("预计总占用（积分）"), costCell{`IF(ISNUMBER(B19),ROUND(B5+B6+B19,6),"")`, costFormula}, labelCell("包含未关联镜头的实扣和冻结。")},
			{labelCell("预计总占用（元）"), costMoney("B", 20), labelCell("按填写的每积分成本折算。")},
			{labelCell("总预算余量（积分）"), costCell{`IF(AND(ISNUMBER(B18),ISNUMBER(B20)),ROUND(B18-B20,6),"")`, costFormula}, labelCell("负数代表预计超支。此处只做试算，不会限制生成或改变团队余额。")},
		}
		for _, row := range rows {
			if err := sheet.row(row...); err != nil {
				return err
			}
		}
		for _, item := range []struct{ name, value string }{
			{"用户 ID", f.UserID}, {"画布 ID", f.CanvasID}, {"镜头归集 ID", f.ShotID}, {"当前文件夹 ID", f.FolderID}, {"模型", f.Model},
			{"类型", costLabelFor(costCapabilityLabels, f.Capability)}, {"结算状态", costLabelFor(costStatusLabels, f.Status)}, {"来源", costLabelFor(map[string]string{"canvas": "团队画布", "create": "未关联画布", "unknown": "历史归属未知"}, f.Source)},
		} {
			if item.value != "" {
				if err := sheet.row(labelCell("筛选 · "+item.name), labelCell(item.value), labelCell("")); err != nil {
					return err
				}
			}
		}
		if f.NoFolder {
			if err := sheet.row(labelCell("筛选 · 文件夹"), labelCell("无当前文件夹"), labelCell("")); err != nil {
				return err
			}
		}
		if f.NoShot {
			return sheet.row(labelCell("筛选 · 镜头"), labelCell("未关联镜头"), labelCell(""))
		}
		return nil
	})
}

func (b *costWorkbook) costPlan(groups []repository.TeamCostGroup) error {
	headers := []string{"团队", "画布", "镜头 / 发起节点", "图片已抽", "视频已抽", "实扣积分", "仍冻结积分", "还需抽图", "图片单价", "还需抽视频", "视频单价", "预计新增", "预计总占用", "镜头预算", "预算余量", "归集ID", "画布ID", "团队ID", "预计总占用折算（元）"}
	return b.sheet("抽卡试算", headers, func(sheet *costSheet) error {
		for _, g := range groups {
			if g.ShotID != "" {
				if err := sheet.costPlanRow(&g); err != nil {
					return err
				}
			}
		}
		// 保留一行供开拍前规划。复制整行时 Excel 会调整引用，计划数不写入订单或实际抽数。
		return sheet.costPlanRow(nil)
	})
}

func (s *costSheet) costPlanRow(g *repository.TeamCostGroup) error {
	input := costCell{kind: costInput}
	team, canvas, shot := input, input, input
	var images, videos, charged, held, shotID, canvasID, teamID costCell
	imagePrice, videoPrice := input, input
	if g != nil {
		team, canvas, shot = labelCell(g.TeamName), labelCell(g.Canvas), labelCell(g.Shot)
		if g.Shot == "" {
			shot = idCell(g.ShotID)
		}
		images, videos = countCell(g.ImageDraws), countCell(g.VideoDraws)
		charged, held = pointsCell(g.Charged), pointsCell(g.Held)
		imagePrice.value = avgCell(g.Images, g.SettledImages).value
		videoPrice.value = avgCell(g.Videos, g.SettledVideos).value
		shotID, canvasID, teamID = idCell(g.ShotID), idCell(g.CanvasID), idCell(g.TeamID)
	}
	row := s.rows + 1
	formula := func(text string) costCell { return costCell{fmt.Sprintf(text, row), costFormula} }
	return s.row(team, canvas, shot, images, videos, charged, held, input, imagePrice, input, videoPrice,
		formula(`IF(OR(COUNTA(H%[1]d:K%[1]d)<>COUNT(H%[1]d:K%[1]d),MIN(H%[1]d:K%[1]d)<0,IFERROR(MOD(H%[1]d,1)+MOD(J%[1]d,1),1)>0),"请检查输入",IF(OR(AND(H%[1]d>0,NOT(ISNUMBER(I%[1]d))),AND(J%[1]d>0,NOT(ISNUMBER(K%[1]d)))),"请填单价",ROUND(H%[1]d*I%[1]d+J%[1]d*K%[1]d,6)))`),
		formula(`IF(ISNUMBER(L%[1]d),ROUND(SUM(F%[1]d:G%[1]d)+L%[1]d,6),"")`),
		input, formula(`IF(AND(ISNUMBER(N%[1]d),ISNUMBER(M%[1]d)),ROUND(N%[1]d-M%[1]d,6),"")`),
		shotID, canvasID, teamID, costMoney("M", row))
}
