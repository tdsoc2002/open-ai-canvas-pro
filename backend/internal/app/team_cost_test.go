package app

import (
	"encoding/csv"
	"fmt"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestTeamCostGroupScopeAndFullMonthExport(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	group, err := svc.CreateTeamGroup("user", "team", "制作组", "worker")
	if err != nil {
		t.Fatal(err)
	}
	when := time.Date(2026, 12, 31, 23, 59, 59, 0, consumptionReportLocation)
	orders := make([]model.BillingOrder, 23)
	for i := range orders {
		id := fmt.Sprintf("order-%02d", i)
		orders[i] = model.BillingOrder{ID: id, IdempotencyKey: id, TeamID: group.ID, UserID: "user", TaskID: "task-" + id, Model: "视频", Capability: "video", Status: "settled", CreatedAt: when, SettledAt: &when,
			TeamCostAttribution: model.TeamOrderAttribution("", "", nil), AmountMicrocredits: 200000, ReservedAmountMicrocredits: 250000, ActualAmountMicrocredits: 200000, RefundedAmountMicrocredits: 50000}
	}
	if err := db.Create(&orders).Error; err != nil {
		t.Fatal(err)
	}
	q := TeamCostQuery{View: "orders", From: "2026-12-01", To: "2026-12-31", NoShot: true, Source: "create"}
	own, err := svc.TeamConsumption(t.Context(), "user", "team", q, 1, 20)
	if err != nil || own.Summary.Orders != 0 {
		t.Fatal("小组费用混入公司", err, own)
	}
	q.IncludeGroups = true
	included, err := svc.TeamConsumption(t.Context(), "user", "team", q, 2, 20)
	if err != nil || len(included.Orders) != 3 || included.Summary.Orders != 23 || included.Summary.Charged != 4600000 || included.Summary.Reserved != 5750000 || included.Summary.Released != 1150000 {
		t.Fatal(err, included)
	}
	q.SpaceID = group.ID
	data, err := svc.TeamConsumptionCSV(t.Context(), "user", "team", q)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(string(data))).ReadAll()
	if err != nil || len(rows) != 24 || rows[1][18] != "order-22" || rows[23][18] != "order-00" || rows[23][10] != "0.250000" {
		t.Fatal("完整导出小组订单", err, rows)
	}
}

func TestTeamCostAccountingAndExport(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	ctx := t.Context()
	start := time.Date(2026, 12, 1, 0, 0, 0, 0, consumptionReportLocation)
	end := start.AddDate(0, 1, 0)
	last := end.Add(-time.Microsecond)
	before := start.Add(-time.Second)
	if err := db.Create(&model.CanvasProject{ID: "c", UserID: "t:team", Title: "新名称"}).Error; err != nil {
		t.Fatal(err)
	}
	seed := func(id, user, team, capability string, state model.BillingStatus, created, timeAt time.Time, actual int64) {
		o := model.BillingOrder{ID: id, IdempotencyKey: id, UserID: user, TeamID: team, TaskID: "task-" + id, Model: "M", Capability: capability, Status: state, CreatedAt: created, AmountMicrocredits: 1000000, ActualAmountMicrocredits: actual,
			TeamCostAttribution: model.TeamCostAttribution{TeamSource: "canvas", TeamCanvasID: "c", TeamCanvasTitle: "=1+2", TeamNodeID: id, TeamShotID: "s1", TeamShotTitle: "镜头一"}}
		if state == model.BillingStatusSettled {
			o.SettledAt = &timeAt
			o.RefundedAmountMicrocredits = o.AmountMicrocredits - actual
		}
		if state == model.BillingStatusRefunded {
			o.RefundedAt = &timeAt
			o.RefundedAmountMicrocredits = o.AmountMicrocredits
		}
		if err := db.Create(&o).Error; err != nil {
			t.Fatal(err)
		}
	}
	seed("i", "worker", "team", "image", "settled", before, start.UTC(), 600001)
	seed("v", "worker", "team", "video", "settled", start, last, 900000)
	seed("r", "worker", "team", "video", "refunded", start, start, 0)
	seed("p", "worker", "team", "video", "uncertain", start, start, 420000)
	seed("t", "user", "team", "text", "settled", start, start, 50000)
	seed("future", "worker", "team", "image", "settled", start, end, 900000)
	seed("outside", "worker", "other", "image", "settled", start, start, 900000)
	q := TeamCostQuery{View: "shots", From: "2026-12-01", To: "2026-12-31"}
	for _, view := range []string{"shots", "models", "canvases", "folders", "members", "matrix", "days", "orders"} {
		q.View = view
		report, err := svc.TeamConsumption(ctx, "user", "team", q, 1, 2)
		if err != nil {
			t.Fatalf("%s: %v", view, err)
		}
		s := report.Summary
		if s.Charged != 1550001 || s.Held != 1000000 || s.Orders != 5 || s.Draws != 4 || s.Refunds != 1 || s.SettledDraws != 2 ||
			s.ImageDraws != 1 || s.VideoDraws != 3 || s.SettledImages != 1 || s.SettledVideos != 1 || s.Reserved != 5000000 ||
			s.Charged+s.Held+s.Released != s.Reserved {
			t.Fatalf("%s summary %+v", view, s)
		}
		var sum int64
		for _, row := range report.Groups {
			sum += row.Charged
		}
		if view != "orders" && sum != s.Charged {
			t.Fatal(view, report.Groups)
		}
		if view == "shots" && (len(report.Groups) != 1 || report.Groups[0].Canvas != "新名称" || report.Groups[0].ShotID != "s1") {
			t.Fatal(report.Groups)
		}
		if view == "days" && len(report.Groups) != 2 {
			t.Fatal(report.Groups)
		}
		if view == "orders" && len(report.Orders) != 2 {
			t.Fatal(report.Orders)
		}
	}
	data, err := svc.TeamConsumptionCSV(ctx, "user", "team", q)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(strings.TrimPrefix(string(data), "\uFEFF"))).ReadAll()
	if err != nil || len(rows) != 6 || !strings.Contains(string(data), "'=1+2") || !strings.Contains(string(data), "0.600001") {
		t.Fatalf("%v %s", err, data)
	}
	book, err := svc.TeamConsumptionWorkbook(ctx, "user", "team", q)
	if err != nil {
		t.Fatal(err)
	}
	verifyCostWorkbook(t, book)
	byOrder := q
	byOrder.TimeBasis = "created"
	byOrder.NoFolder = true
	created, err := svc.TeamConsumption(ctx, "user", "team", byOrder, 1, 20)
	if err != nil || created.Summary.Charged != 1850000 || len(created.Orders) != 5 {
		t.Fatal("跨月下单", err, created)
	}
	byOrder.NoShot = true
	empty, err := svc.TeamConsumption(ctx, "user", "team", byOrder, 1, 20)
	if err != nil || empty.Summary.Orders != 0 {
		t.Fatal("未关联镜头", err, empty)
	}
	for _, bad := range []TeamCostQuery{{View: "orders", TimeBasis: "invalid"}, {View: "orders", SpaceID: "other"}, {View: "shots", ShotID: "s1"}, {View: "orders", FolderID: "x", NoFolder: true}, {View: "orders", CanvasID: "c", ShotID: "s1", NoShot: true}} {
		if _, err := svc.TeamConsumptionWorkbook(ctx, "user", "team", bad); err == nil {
			t.Fatalf("invalid filter accepted: %+v", bad)
		}
	}
	report, err := svc.TeamConsumption(ctx, "worker", "team", q, 1, 20)
	if err != nil || report.Summary.Charged != 1500001 || len(report.Orders) != 4 {
		t.Fatal(err, report)
	}
	q.UserID = "user"
	if _, err := svc.TeamConsumptionCSV(ctx, "worker", "team", q); err == nil {
		t.Fatal("member exported someone else's orders")
	}
	if _, err := svc.TeamConsumptionWorkbook(ctx, "worker", "team", q); err == nil {
		t.Fatal("member exported someone else's workbook")
	}
	q.UserID = ""
	q.IncludeGroups = true
	if _, err := svc.TeamConsumption(ctx, "worker", "team", q, 1, 20); err == nil {
		t.Fatal("member included subgroups")
	}
	q.IncludeGroups = false
	if _, err := svc.TeamConsumption(ctx, "user", "other", q, 1, 20); err == nil {
		t.Fatal("cross-team read")
	}
	if err := db.Delete(&model.CanvasProject{}, "id = ?", "c").Error; err != nil {
		t.Fatal(err)
	}
	q.CanvasID, q.ShotID, q.View = "c", "s1", "shots"
	report, err = svc.TeamConsumption(ctx, "user", "team", q, 1, 20)
	if err != nil || len(report.Groups) != 1 || !strings.Contains(report.Groups[0].Canvas, "已删除") || report.Groups[0].Charged != 1550001 {
		t.Fatal(err, report)
	}
}

func TestTeamCostAttributionAndRetry(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	for _, id := range []string{"project", "other-project"} {
		if err := db.Create(&model.CanvasProject{ID: id, UserID: model.TeamContentKey("team"), Title: "拍摄计划"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	req := creationTextRequest()
	req.Operation, req.ProjectID, req.IdempotencyKey = "text", "project", "first"
	req.Input["textOptions"] = map[string]any{"stream": false}
	req.Input["metadata"] = map[string]any{"billingShotId": "code:S01", "billingShotTitle": "S01", "nodeId": "n1"}
	quote, err := svc.TeamWorkspaceTask("worker", "team", req, true)
	if err != nil {
		t.Fatal(err)
	}
	cap := quote.(map[string]int64)["maxChargeMicrocredits"]
	req.MaxChargeMicrocredits = &cap
	submit := func() *model.BillingOrder {
		result, err := svc.TeamWorkspaceTask("worker", "team", req, false)
		if err != nil {
			t.Fatal(err)
		}
		order, err := svc.repo.BillingOrder(result.(*model.Task).BillingOrderID)
		if err != nil {
			t.Fatal(err)
		}
		return order
	}
	first := submit()
	if first.TeamCanvasTitle != "拍摄计划" || first.TeamShotID != "code:S01" || first.TeamNodeID != "n1" || first.ID != submit().ID {
		t.Fatal("incorrect snapshot or replay", first)
	}
	req.IdempotencyKey = "retry"
	req.Input["metadata"] = map[string]any{"nodeId": "n2", "retryOf": first.TaskID}
	again := submit()
	if again.TeamShotID != first.TeamShotID || again.TeamShotTitle != "S01" || again.TeamNodeID != "n2" {
		t.Fatal("retry lost attribution", again)
	}
	req.ProjectID, req.IdempotencyKey = "other-project", "other"
	if other := submit(); other.TeamShotID != "n2" {
		t.Fatal("cross-project retry relabelled order", other)
	}
	report, err := svc.TeamConsumption(t.Context(), "user", "team", TeamCostQuery{View: "shots", CanvasID: "project"}, 1, 20)
	if err != nil || len(report.Groups) != 1 || report.Summary.Orders != 2 || report.Summary.Held != 2*cap || report.Summary.Draws != 0 || report.Summary.Charged != 0 {
		t.Fatal(err, report)
	}
}
