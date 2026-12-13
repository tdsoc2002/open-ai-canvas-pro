package database

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestTeamCostMigration(t *testing.T) {
	db, err := Open(Config{Driver: "sqlite", DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for _, sql := range []string{
		"CREATE TABLE billing_orders (id TEXT PRIMARY KEY, team_id TEXT, task_id TEXT, settled_at TIMESTAMP)",
		"CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id TEXT, project_id TEXT, input_json TEXT)",
		"CREATE TABLE canvas_projects (id TEXT PRIMARY KEY, user_id TEXT, title TEXT)",
		"INSERT INTO canvas_projects VALUES ('c','t:a','镜头表')",
		`INSERT INTO tasks VALUES ('t','t:a','c','{"metadata":{"sourceNodeId":"s","nodeId":"n"}}'),('gone','t:a','','{}'),('create','t:a','','{"metadata":{"source":"create-page"}}')`,
		"INSERT INTO billing_orders VALUES ('1','a','t',NULL),('2','a','gone',NULL),('3','a','create',NULL),('4','b','t',NULL)",
	} {
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := db.Transaction(migrateTeamCostAttribution); err != nil {
			t.Fatal(err)
		}
	}
	var rows []model.BillingOrder
	if err := db.Order("id").Find(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if len(rows) != 4 || rows[0].TeamCanvasTitle != "镜头表" || rows[0].TeamNodeID != "n" || rows[0].TeamShotID != "s" || rows[1].TeamSource != "" || rows[2].TeamSource != "create" || rows[3].TeamSource != "" {
		t.Fatalf("%+v", rows)
	}
}
