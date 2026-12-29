package database

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func TestTeamMigrationPreservesPersonalPayerAndHolds(t *testing.T) {
	withTeamMigrationDB(t, verifyTeamMigration)
}

func withTeamMigrationDB(t *testing.T, verify func(*testing.T, *gorm.DB)) {
	t.Helper()
	t.Run("SQLite", func(t *testing.T) {
		db, err := Open(Config{Driver: "sqlite", DSN: filepath.Join(t.TempDir(), "v105.db")})
		if err != nil {
			t.Fatal(err)
		}
		conn, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		verify(t, db)
	})
	t.Run("PostgreSQL", func(t *testing.T) {
		dsn := strings.TrimSpace(os.Getenv("CANVAS_TEST_POSTGRES_DSN"))
		if dsn == "" {
			t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
		}
		base, err := Open(Config{Driver: "postgres", DSN: dsn})
		if err != nil {
			t.Fatal(err)
		}
		conn, err := base.DB()
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		schema := fmt.Sprintf("test_team_migration_%d", time.Now().UnixNano())
		if err = base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
			t.Fatal(err)
		}
		defer func() {
			if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
				t.Error(err)
			}
		}()
		dsn, err = postgresDSNWithSearchPath(dsn, schema)
		if err != nil {
			t.Fatal(err)
		}
		db, err := Open(Config{Driver: "postgres", DSN: dsn})
		if err != nil {
			t.Fatal(err)
		}
		isolated, err := db.DB()
		if err != nil {
			t.Fatal(err)
		}
		defer isolated.Close()
		verify(t, db)
	})
}

func createLegacyUploadOwnerTables(t *testing.T, db *gorm.DB) []string {
	t.Helper()
	tables := []string{"user_daily_upload_usages", "resources", "assets"}
	for _, table := range tables {
		if err := db.Exec("CREATE TABLE " + table + " (id varchar(64) PRIMARY KEY, user_id varchar(36))").Error; err != nil {
			t.Fatal(err)
		}
	}
	return tables
}

func TestTeamUploadOwnerKeys(t *testing.T) {
	withTeamMigrationDB(t, func(t *testing.T, db *gorm.DB) {
		tables := createLegacyUploadOwnerTables(t, db)
		for _, table := range tables {
			if err := db.Exec("INSERT INTO " + table + " VALUES ('personal', 'owner')").Error; err != nil {
				t.Fatal(err)
			}
		}
		for range 2 {
			if err := db.Transaction(migrateTeamUploadOwnerKeys); err != nil {
				t.Fatal(err)
			}
		}
		team := model.TeamContentKey("12345678-1234-1234-1234-123456789012")
		for _, table := range tables {
			if err := db.Exec("INSERT INTO "+table+" VALUES ('team', ?)", team).Error; err != nil {
				t.Fatal(err)
			}
			var owners []string
			if err := db.Table(table).Order("id").Pluck("user_id", &owners).Error; err != nil {
				t.Fatal(err)
			}
			if len(owners) != 2 || owners[0] != "owner" || owners[1] != team {
				t.Fatalf("%s: unexpected upload owners: %v", table, owners)
			}
		}
	})
}

func TestTeamMigrationKeepsExistingSpaceAsRoot(t *testing.T) {
	db, err := Open(Config{Driver: "sqlite", DSN: filepath.Join(t.TempDir(), "v106.db")})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if err := db.Exec(`CREATE TABLE teams (id varchar(36) PRIMARY KEY, name varchar(80) NOT NULL, owner_user_id varchar(36) NOT NULL, status varchar(16) NOT NULL, created_at datetime, updated_at datetime)`).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Exec(`INSERT INTO teams (id,name,owner_user_id,status) VALUES ('existing','原工作室','owner','active')`).Error; err != nil {
		t.Fatal(err)
	}
	for _, step := range schemaMigrations {
		if step.version == 107 {
			if err := db.Transaction(step.apply); err != nil {
				t.Fatal(err)
			}
		}
	}
	var roots int64
	if err := db.Model(&model.Team{}).Where("id = ? AND owner_user_id = ? AND name = ? AND parent_id = ''", "existing", "owner", "原工作室").Count(&roots).Error; err != nil || roots != 1 {
		t.Fatalf("original space not preserved as root: count=%d err=%v", roots, err)
	}
}

func TestTeamOrganizationMigration(t *testing.T) {
	withTeamMigrationDB(t, verifyOrganizationMigration)
}

func TestTeamInviteLinksKeepOldDigest(t *testing.T) {
	withTeamMigrationDB(t, func(t *testing.T, db *gorm.DB) {
		expiresAtType := "timestamp"
		if db.Dialector.Name() == "postgres" {
			expiresAtType = "timestamptz"
		}
		if err := db.Exec(fmt.Sprintf(`CREATE TABLE team_invite_codes (
			team_id varchar(36) PRIMARY KEY, digest varchar(64) NOT NULL,
			issuer_id varchar(36) NOT NULL, expires_at %s NOT NULL)`, expiresAtType)).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Exec("CREATE UNIQUE INDEX idx_team_invite_codes_digest ON team_invite_codes (digest)").Error; err != nil {
			t.Fatal(err)
		}
		expiry := time.Now().UTC().Add(time.Hour).Truncate(time.Second)
		if err := db.Exec("INSERT INTO team_invite_codes VALUES ('team', 'old', 'owner', ?)", expiry).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Transaction(migrateTeamInviteLinks); err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.TeamInviteCode{ID: "second", TeamID: "team", Digest: "new", IssuerID: "owner", ExpiresAt: expiry}).Error; err != nil {
			t.Fatal(err)
		}
		var old model.TeamInviteCode
		if err := db.Where("digest = ?", "old").Take(&old).Error; err != nil || old.ID == "" || old.TeamID != "team" || old.IssuerID != "owner" || !old.ExpiresAt.Equal(expiry) || old.CodeCipher != "" {
			t.Fatal("迁移后旧邀请丢失或内容变化", err)
		}
	})
}

func verifyOrganizationMigration(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	// 只回退 118 改过的团队结构，保留后续迁移的账本记录。
	for _, stmt := range []string{
		"DELETE FROM schema_migrations WHERE version = 118",
		"DROP TABLE team_invite_codes",
		"ALTER TABLE teams DROP COLUMN created_by",
		"ALTER TABLE teams DROP COLUMN type",
		"ALTER TABLE team_memberships DROP COLUMN can_create_team",
		"INSERT INTO teams (id,name,owner_user_id,parent_id,status) VALUES ('o','组织','u','','active'),('g','团队','u','o','active'),('s','工作室','u','','active')",
		"INSERT INTO team_memberships (id,team_id,user_id,role,status) VALUES ('root','o','u','owner','active'),('m','g','u','owner','active'),('former','g','u','owner','left'),('solo','s','u','owner','active'),('mo','o','v','member','active'),('mg','g','v','member','active')",
	} {
		if err := db.Exec(stmt).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, row := range []any{
		&model.CreditAccount{Kind: model.CreditAccountTeamPool, TeamID: "g", AvailableMicrocredits: 700},
		&model.CreditAccount{Kind: model.CreditAccountTeamMember, TeamID: "g", MembershipID: "m", AvailableMicrocredits: 250, ReservedMicrocredits: 50, Version: 6},
		&model.CanvasProject{ID: "board", Title: "旧画布", UserID: model.TeamContentKey("g")},
		&model.Asset{ID: "asset", UserID: model.TeamContentKey("g"), Title: "旧素材", Kind: "text", PayloadJSON: "{}"},
		&model.TeamInvitation{ID: "inv", TeamID: "g", InviterUserID: "u", InviteeUserID: "x", Status: model.InvitationPending, ExpiresAt: time.Now().Add(time.Hour)},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 2; i++ {
		if err := MigrateSchema(db); err != nil {
			t.Fatal(err)
		}
	}
	if err := RequireSchemaVersion(db); err != nil {
		t.Fatal(err)
	}
	if !db.Migrator().HasIndex(&model.TeamMembership{}, "idx_team_active_member") || !db.Migrator().HasTable(&model.TeamInviteCode{}) {
		t.Fatal("成员唯一索引或邀请码表缺失")
	}
	var err error
	for id, kind := range map[string]string{"o": model.SpaceOrganization, "g": model.SpaceTeam, "s": model.SpaceIndependent} {
		var team model.Team
		if err = db.Where("id = ?", id).Take(&team).Error; err != nil || team.Type != kind || team.CreatedBy != "u" || (team.OwnerUserID == "") != (id == "g") {
			t.Fatal(team, err)
		}
	}
	for _, q := range []string{
		"SELECT COUNT(*) FROM team_memberships WHERE id='former' AND role='owner' AND status='left'",
		"SELECT COUNT(*) FROM team_memberships WHERE id='mg' AND role='member' AND status='active' AND NOT can_create_team",
		"SELECT COUNT(*) FROM credit_accounts WHERE id='team_pool:g' AND available_microcredits=700",
		"SELECT COUNT(*) FROM credit_accounts WHERE id='team_member:m' AND available_microcredits=250 AND reserved_microcredits=50 AND version=6",
		"SELECT COUNT(*) FROM canvas_projects WHERE id='board' AND user_id='t:g'",
		"SELECT COUNT(*) FROM assets WHERE id='asset' AND user_id='t:g'",
		"SELECT COUNT(*) FROM team_invitations WHERE id='inv' AND team_id='g' AND status='pending'",
	} {
		var count int64
		if e := db.Raw(q).Scan(&count).Error; e != nil || count != 1 {
			t.Errorf("迁移后数据不符 %s count=%d err=%v", q, count, e)
		}
	}
	var m model.TeamMembership
	if err = db.Where("id = ?", "m").Take(&m).Error; err != nil || m.Role != model.TeamLeader || m.CanCreateTeam {
		t.Fatal(m, err)
	}
}

func verifyTeamMigration(t *testing.T, db *gorm.DB) {
	t.Helper()
	for _, sql := range []string{
		`CREATE TABLE credit_accounts (user_id varchar(36) PRIMARY KEY, available_microcredits bigint, reserved_microcredits bigint, version bigint, created_at timestamp, updated_at timestamp)`,
		`INSERT INTO credit_accounts VALUES ('before',230,75,7,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),('debt',-8,0,3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
		`CREATE TABLE billing_orders (id varchar(36) PRIMARY KEY, user_id varchar(36), amount_microcredits bigint, reserved_amount_microcredits bigint, status varchar(24))`,
		`INSERT INTO billing_orders VALUES ('running','before',75,75,'running')`,
		`CREATE TABLE credit_ledger_entries (id varchar(36) PRIMARY KEY, user_id varchar(36), amount_microcredits bigint)`,
		`INSERT INTO credit_ledger_entries VALUES ('entry','before',75)`,
	} {
		if err := db.Exec(sql).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Transaction(migrateTeamWorkspaces); err != nil {
		t.Fatal(err)
	}
	for _, pool := range []string{"team-a", "team-b"} {
		if err := db.Create(&model.CreditAccount{Kind: model.CreditAccountTeamPool, TeamID: pool}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Transaction(migrateTeamWorkspaces); err != nil {
		t.Fatalf("rerun: %v", err)
	}
	for _, expected := range []model.CreditAccount{{UserID: "before", AvailableMicrocredits: 230, ReservedMicrocredits: 75, Version: 7}, {UserID: "debt", AvailableMicrocredits: -8, Version: 3}} {
		var account model.CreditAccount
		if err := db.Where("user_id = ?", expected.UserID).Take(&account).Error; err != nil {
			t.Fatal(err)
		}
		if account.ID != model.PersonalCreditAccountID(expected.UserID) || account.Kind != model.CreditAccountPersonal || account.AvailableMicrocredits != expected.AvailableMicrocredits || account.ReservedMicrocredits != expected.ReservedMicrocredits || account.Version != expected.Version {
			t.Fatalf("changed personal balance: %+v", account)
		}
	}
	var order model.BillingOrder
	var entry model.CreditLedgerEntry
	if err := db.First(&order, "id = ?", "running").Error; err != nil {
		t.Fatal(err)
	}
	if err := db.First(&entry, "id = ?", "entry").Error; err != nil {
		t.Fatal(err)
	}
	if order.BillingAccountID != model.PersonalCreditAccountID("before") || order.Status != model.BillingStatusRunning || order.ReservedAmountMicrocredits != 75 || entry.AccountID != order.BillingAccountID || entry.AmountMicrocredits != 75 {
		t.Fatalf("history changed: order=%+v entry=%+v", order, entry)
	}
}
