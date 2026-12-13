package app

import (
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestCanvasShotNumberingAndOrigin(t *testing.T) {
	svc, db, _, _ := creationTestService(t)
	c := model.CanvasProject{ID: "board", UserID: "user", PayloadJSON: `{"nodes":[{"id":"table","metadata":{"storyboard":{"rows":[{"id":"one"},{"id":"two"}]}}},{"id":"first","type":"image"}]}`}
	if err := db.Create(&c).Error; err != nil {
		t.Fatal(err)
	}
	change := func(r CanvasShotChange) model.CanvasShot {
		t.Helper()
		result, err := svc.ChangeCanvasShots(t.Context(), "user", "", c.ID, r)
		if err != nil {
			t.Fatal(err)
		}
		return result.(model.CanvasShot)
	}
	table := CanvasShotChange{Action: "table", TableID: "table", Episode: 1}
	change(table)
	change(table)
	shots, err := svc.repo.CanvasShots("user", "canvas:board")
	if err != nil || len(shots) != 2 || shots[1].Code != "E01-S002" {
		t.Fatal(shots, err)
	}
	first := shots[0]
	if sh := change(CanvasShotChange{Action: "insert", ShotID: first.ID}); sh.Code != "E01-S001A" {
		t.Fatal(sh)
	}
	if sh := change(CanvasShotChange{Action: "create", Episode: 1}); sh.Code != "E01-S003" {
		t.Fatal(sh)
	}
	next := change(CanvasShotChange{Action: "create", Episode: 2})
	if next.Code != "E02-S001" || shotLetters(27) != "AA" {
		t.Fatal(next)
	}
	if _, err := svc.ChangeCanvasShots(t.Context(), "other", "", c.ID, table); err == nil {
		t.Fatal("跨用户写入")
	}
	if _, err := svc.ChangeCanvasShots(t.Context(), "user", "", c.ID, CanvasShotChange{Action: "assign", ShotID: next.ID, Targets: []model.CanvasTargetRef{{Kind: "image", RootID: "missing"}}}); err == nil {
		t.Fatal("节点不存在")
	}
	ref := model.CanvasTargetRef{RootID: "first", Kind: "image", RowKey: rowIdentity("table", "one")}
	var previous string
	for _, status := range []string{"settled", "refunded", "running"} {
		order := model.BillingOrder{ID: status, UserID: "user", IdempotencyKey: status, TaskID: status, Capability: "image", Status: model.BillingStatus(status), ActualAmountMicrocredits: 88, TeamCostAttribution: model.TeamCostAttribution{TeamCanvasID: c.ID, CanvasTarget: &ref}}
		if err := svc.repo.Transaction(func(tx *repository.Repository) error {
			return recordCanvasTarget(tx, &model.Task{UserID: "user", ProjectID: c.ID}, &order)
		}); err != nil {
			t.Fatal(err)
		}
		if order.TeamShotID != first.ID || order.CanvasCreationID == "" || previous != "" && order.CanvasCreationID != previous {
			t.Fatal("未沿用分镜行或创作目标")
		}
		previous = order.CanvasCreationID
		if err := db.Create(&order).Error; err != nil {
			t.Fatal(err)
		}
	}
	change(CanvasShotChange{Action: "assign", ShotID: next.ID, Targets: []model.CanvasTargetRef{ref}})
	change(table)
	totals, err := svc.repo.CanvasDrawTotals("user", "board", "canvas:board", "user")
	if err != nil || len(totals) != 1 || totals[0].Draws != 3 || totals[0].Settled != 1 || totals[0].Refunded != 1 || totals[0].Charged != 88 {
		t.Fatal(totals, err)
	}
	rows, err := svc.repo.CanvasTargets("user", "board", nil)
	if err != nil || len(rows) != 1 || rows[0].ShotID != next.ID {
		t.Fatal(rows, err)
	}
	var original model.BillingOrder
	if err = db.First(&original, "id=?", "settled").Error; err != nil || original.TeamShotID != first.ID {
		t.Fatal("改组影响历史订单", err)
	}
}

func TestCanvasDrawMemberScope(t *testing.T) {
	svc, db := newTeamGenerationTestService(t)
	owner := model.TeamContentKey("team")
	for _, row := range []any{
		&model.CanvasProject{ID: "board", UserID: owner},
		&model.CanvasCreation{ID: "target", OwnerKey: owner, CanvasID: "board", Kind: "image", RootID: "first"},
		&model.BillingOrder{ID: "one", UserID: "user", TeamID: "team", Capability: "image", Status: "settled", TeamCostAttribution: model.TeamCostAttribution{TeamCanvasID: "board", CanvasCreationID: "target"}},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for user, n := range map[string]int{"user": 1, "worker": 0} {
		data, err := svc.CanvasShotReport(t.Context(), user, "team", "board", "target", 1)
		if err != nil || len(data.([]repository.CanvasDraw)) != n {
			t.Fatal(user, data, err)
		}
	}
}
