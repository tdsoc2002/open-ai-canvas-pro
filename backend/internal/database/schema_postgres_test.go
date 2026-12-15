package database

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"

	"gorm.io/gorm"
)

func TestPostgresModelDispatchRejectsOldWorkerClaims(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
	}
	db, err := Open(Config{Driver: "postgres", DSN: dsn})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	rollback := errors.New("rollback isolated task dispatch schema")
	err = db.Transaction(func(tx *gorm.DB) error {
		schema := fmt.Sprintf("task_dispatch_%d", time.Now().UnixNano())
		for _, sql := range []string{
			"CREATE SCHEMA " + schema,
			"SET LOCAL search_path TO " + schema,
			"CREATE TABLE tasks (status text, lease_owner text)",
			"INSERT INTO tasks VALUES ('queued', ''), ('running', ''), ('running', 'existing')",
			"CREATE TABLE system_settings (key text PRIMARY KEY, value_json text)",
			`INSERT INTO system_settings VALUES ('runtime_policy', '{"task":{"activeTaskLimit":16,"imageUpscaleModelLimits":[{"channelModelId":"limited","concurrency":1}]}}')`,
		} {
			if err := tx.Exec(sql).Error; err != nil {
				return err
			}
		}
		if err := migrateTaskModelDispatch(tx); err != nil {
			return err
		}
		var preserved bool
		if err := tx.Raw(`SELECT value_json::jsonb = '{"task":{"activeTaskLimit":16,"modelConcurrencyLimits":[{"channelModelId":"limited","concurrency":1}]}}'::jsonb FROM system_settings`).Scan(&preserved).Error; err != nil || !preserved {
			return fmt.Errorf("policy migration: preserved=%v err=%v", preserved, err)
		}
		for _, step := range []struct {
			sql  string
			rows int64
		}{
			{"UPDATE tasks SET status='running', lease_owner='old' WHERE lease_owner=''", 0},
			{"UPDATE tasks SET status='succeeded', lease_owner='' WHERE lease_owner='existing'", 1},
			{"SET LOCAL yingce.task_dispatch = 'v2'", 0},
			{"UPDATE tasks SET status='running', lease_owner='new' WHERE status IN ('queued','running')", 2},
		} {
			result := tx.Exec(step.sql)
			if result.Error != nil || result.RowsAffected != step.rows {
				return fmt.Errorf("%s: got %d rows, want %d, err=%v", step.sql, result.RowsAffected, step.rows, result.Error)
			}
		}
		return rollback
	})
	if !errors.Is(err, rollback) {
		t.Fatal(err)
	}
}

func TestPostgresCanvasFolderOwnerMigration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
	}
	db, err := Open(Config{Driver: "postgres", DSN: dsn})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`CREATE TEMP TABLE canvas_folders (id varchar(36) PRIMARY KEY, user_id varchar(36), name varchar(40) NOT NULL) ON COMMIT DROP`).Error; err != nil {
			return err
		}
		if err := tx.Exec(`INSERT INTO canvas_folders (id, user_id, name) VALUES ('personal', 'owner', '原文件夹')`).Error; err != nil {
			return err
		}
		if err := migrateCanvasFolderOwnerKeys(tx); err != nil {
			return err
		}
		ownerKey := model.TeamContentKey("12345678-1234-1234-1234-123456789012")
		if err := tx.Exec(`INSERT INTO canvas_folders (id, user_id, name) VALUES ('team', ?, '团队文件夹')`, ownerKey).Error; err != nil {
			return err
		}
		var folders []model.CanvasFolder
		if err := tx.Order("id").Find(&folders).Error; err != nil {
			return err
		}
		if len(folders) != 2 || folders[0].UserID != "owner" || folders[0].Name != "原文件夹" || folders[1].UserID != ownerKey {
			return fmt.Errorf("迁移后归属或原有文件夹不符: %+v", folders)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestPostgresAssetIDMigration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_DSN"))
	if dsn == "" {
		t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
	}

	base, err := Open(Config{Driver: "postgres", DSN: dsn})
	if err != nil {
		t.Fatalf("open postgres: %v", err)
	}
	baseSQL, err := base.DB()
	if err != nil {
		t.Fatalf("postgres sql db: %v", err)
	}
	defer baseSQL.Close()

	schemaName := fmt.Sprintf("asset_id_migration_%d", time.Now().UnixNano())
	if err := base.Exec(`CREATE SCHEMA "` + schemaName + `"`).Error; err != nil {
		t.Fatalf("create test schema: %v", err)
	}
	defer func() {
		if err := base.Exec(`DROP SCHEMA IF EXISTS "` + schemaName + `" CASCADE`).Error; err != nil {
			t.Errorf("drop test schema: %v", err)
		}
	}()

	testDSN, err := postgresDSNWithSearchPath(dsn, schemaName)
	if err != nil {
		t.Fatalf("test postgres dsn: %v", err)
	}
	db, err := Open(Config{Driver: "postgres", DSN: testDSN})
	if err != nil {
		t.Fatalf("open test schema: %v", err)
	}
	dbSQL, err := db.DB()
	if err != nil {
		t.Fatalf("test schema sql db: %v", err)
	}
	defer dbSQL.Close()

	for _, statement := range []string{
		`CREATE TABLE assets (id varchar(36) PRIMARY KEY)`,
		`CREATE TABLE project_asset_links (id varchar(36) PRIMARY KEY, asset_id varchar(36))`,
		`CREATE TABLE project_asset_candidates (id varchar(36) PRIMARY KEY, resolved_asset_id varchar(36))`,
		`CREATE TABLE asset_versions (id varchar(36) PRIMARY KEY, asset_id varchar(36))`,
	} {
		if err := db.Exec(statement).Error; err != nil {
			t.Fatalf("create legacy table: %v", err)
		}
	}
	if err := MigrateSchema(db); err != nil {
		t.Fatalf("migrate schema: %v", err)
	}

	for _, migration := range assetIDColumnMigrations {
		var length int64
		if err := db.Raw(
			"SELECT character_maximum_length FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?",
			migration.table,
			migration.column,
		).Scan(&length).Error; err != nil {
			t.Fatalf("read migrated column %s.%s: %v", migration.table, migration.column, err)
		}
		if length != model.AssetIDMaxLength {
			t.Fatalf("%s.%s length = %d, want %d", migration.table, migration.column, length, model.AssetIDMaxLength)
		}
	}

	assetID := "generation_" + strings.Repeat("a", 64)
	if err := db.Create(&model.Asset{ID: assetID, UserID: "user-1", Kind: "image"}).Error; err != nil {
		t.Fatalf("insert deterministic generation asset: %v", err)
	}
	if err := db.Create(&model.ProjectAssetLink{ID: "link-1", ProjectID: "project-1", AssetID: assetID}).Error; err != nil {
		t.Fatalf("insert project asset link: %v", err)
	}
	if err := db.Create(&model.ProjectAssetCandidate{ID: "candidate-1", ProjectID: "project-1", ResolvedAssetID: assetID}).Error; err != nil {
		t.Fatalf("insert project asset candidate: %v", err)
	}
	if err := db.Create(&model.AssetVersion{ID: "version-1", AssetID: assetID, Version: 1}).Error; err != nil {
		t.Fatalf("insert asset version: %v", err)
	}
}

func postgresDSNWithSearchPath(dsn string, schemaName string) (string, error) {
	parsed, err := url.Parse(dsn)
	if err != nil {
		return "", err
	}
	query := parsed.Query()
	query.Set("search_path", schemaName)
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}
