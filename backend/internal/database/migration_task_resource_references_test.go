package database

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestTaskResourceReferencesMigrationDoesNotReconcileExistingTaskColumns(t *testing.T) {
	db, err := Open(Config{Driver: "sqlite", DSN: t.TempDir() + "/tasks.db"})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	if err := db.Exec(`CREATE TABLE tasks (
		id varchar(36) PRIMARY KEY,
		user_id varchar(64),
		input_json text,
		result_json text
	)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Transaction(migrateTaskResourceReferences); err != nil {
		t.Fatal(err)
	}
	columns, err := db.Migrator().ColumnTypes(&model.Task{})
	if err != nil {
		t.Fatal(err)
	}
	if len(columns) != 5 || !db.Migrator().HasColumn(&model.Task{}, "ResourceReferencesIndexed") {
		t.Fatal("migration changed unrelated task columns")
	}
	if !db.Migrator().HasConstraint(&model.Task{}, "ResourceReferences") {
		t.Fatal("task resource reference foreign key was not created")
	}
}
