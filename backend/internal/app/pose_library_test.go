package app

import (
	"encoding/json"
	"fmt"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func newPoseLibraryTestService(t *testing.T) (*Service, *model.User) {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.AutoMigrate(&model.PoseLibraryItem{}, &model.PoseLibrarySource{}, &model.AdminAuditEvent{}); err != nil {
		t.Fatal(err)
	}
	return &Service{repo: repository.New(db), dataDir: t.TempDir()}, &model.User{ID: "editor", Role: model.UserRoleAdmin}
}

func TestAdminPoseLibraryPagingAndImportedKeywords(t *testing.T) {
	s, admin := newPoseLibraryTestService(t)
	items := make([]map[string]any, 101)
	for i := range items {
		items[i] = map[string]any{
			"key": fmt.Sprintf("pose-%d", i), "name": "站立", "system": "基础", "group": "standing",
			"keywords": []string{fmt.Sprintf("关键词-%03d", i)}, "image": "https://example.invalid/pose.png",
		}
	}
	pack, err := json.Marshal(map[string]any{
		"format": "yingce-pose-library", "version": 1, "source": map[string]string{"key": "demo"}, "items": items,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ImportPoseLibrary(admin, PoseLibraryImportRequest{Data: pack, Systems: []string{"基础"}}); err != nil {
		t.Fatal(err)
	}
	for page, count := range []int{100, 1} {
		result, err := s.AdminPoseLibraryItems(admin, PoseLibraryAdminQuery{Page: page + 1, PageSize: 100})
		if err != nil {
			t.Fatal(err)
		}
		if result.PageSize != 100 || result.Total != 101 || len(result.Items) != count || result.Items[0].ExternalKey != fmt.Sprintf("pose-%d", page*100) {
			t.Errorf("page %d: pageSize=%d total=%d rows=%d", page+1, result.PageSize, result.Total, len(result.Items))
		}
	}
	filter := PoseLibraryAdminQuery{Keyword: "关键词-001"}
	row, err := s.AdminPoseLibraryItems(admin, filter)
	if err != nil || len(row.Items) != 1 {
		t.Fatalf("initial search: %v, %v", row, err)
	}
	id := row.Items[0].ID
	enabled, code, name := false, "P001", "站立侧面"
	for _, patch := range []PoseLibraryUpdateItemRequest{{Enabled: &enabled}, {Code: &code, Name: &name}} {
		if _, err := s.UpdatePoseLibraryItem(admin, id, patch); err != nil {
			t.Fatal(err)
		}
		result, err := s.AdminPoseLibraryItems(admin, filter)
		if err != nil || len(result.Items) != 1 || result.Items[0].ID != id || result.Items[0].GroupKey != "demo:standing" || result.Items[0].Enabled {
			t.Fatalf("lost imported metadata after update: %v, %v", result, err)
		}
	}
}

func TestAdminPoseLibraryEditingCustomCodeRegroupsCatalog(t *testing.T) {
	s, admin := newPoseLibraryTestService(t)
	member := &model.User{ID: "member", Role: model.UserRoleUser}
	image := testPNG(t, 4, 4)
	var id string
	for _, angle := range []string{"正面", "侧面"} {
		item, err := s.CreatePoseLibraryItem(admin, PoseLibraryCreateItemRequest{Name: "站立", Angle: angle, Code: "A", Data: image})
		if err != nil {
			t.Fatal(err)
		}
		id = item.ID
	}
	for _, step := range []struct {
		code string
		want int64
	}{{"B", 2}, {"A", 1}, {"", 2}} {
		if _, err := s.UpdatePoseLibraryItem(admin, id, PoseLibraryUpdateItemRequest{Code: &step.code}); err != nil {
			t.Fatal(err)
		}
		catalog, err := s.PoseLibraryCatalog(member, PoseLibraryCatalogQuery{PageSize: 100})
		if err != nil || catalog.PageSize != 60 || catalog.Total != step.want {
			t.Fatalf("catalog after editing code to %q: %v, %v", step.code, catalog, err)
		}
	}
}
