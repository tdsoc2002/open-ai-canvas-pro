package app

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func migrateOfficialResourceAccessTestTables(t *testing.T, db *gorm.DB) {
	t.Helper()
	if err := db.AutoMigrate(
		&model.OfficialAsset{}, &model.OfficialAssetImport{},
		&model.Asset{}, &model.AssetVersion{}, &model.AssetRepresentation{},
		&model.Project{}, &model.ProjectAssetLink{},
	); err != nil {
		t.Fatal(err)
	}
}

func TestPersonalCharacterRetainsOfficialResourcesAfterUnpublish(t *testing.T) {
	svc, db := newProjectWorkbenchReadTestService(t)
	svc.dataDir = t.TempDir()
	if err := os.MkdirAll(filepath.Join(svc.dataDir, "resources"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(svc.dataDir, "resources", "voice.mp3"), []byte("audio-test"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&model.Resource{}, &model.OfficialAsset{}, &model.OfficialAssetImport{}, &model.CanvasEditLease{}, &model.SystemSetting{}); err != nil {
		t.Fatal(err)
	}
	const snapshot = `{"versionId":"original","definition":{"role":"主角"},"representations":[{"resourceId":"shared-image","role":"front","mediaType":"image","status":"ready"}],"voice":{"profile":{"sampleResourceId":"shared-audio"}}}`
	for _, row := range []any{
		&model.Resource{ID: "shared-image", UserID: "admin", Kind: "image", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: "image.png", MimeType: "image/png"},
		&model.Resource{ID: "shared-audio", UserID: "admin", Kind: "audio", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: "voice.mp3", MimeType: "audio/mpeg", Size: 10},
		&model.OfficialAsset{ID: "official", ResourceID: "shared-image", MediaType: model.OfficialAssetMediaTypeEntity, Status: model.OfficialAssetStatusDraft, CharacterSnapshotJSON: snapshot},
		&model.OfficialAsset{ID: "audio-draft", ResourceID: "shared-audio", MediaType: model.OfficialAssetMediaTypeAudio, Status: model.OfficialAssetStatusDraft},
		&model.Asset{ID: "personal", UserID: "user", Kind: "entity", Category: model.AssetCategoryCharacter},
		&model.AssetVersion{ID: "version", AssetID: "personal"},
		&model.AssetRepresentation{ID: "representation", AssetVersionID: "version", ResourceID: "shared-image", Role: "front"},
		&model.VoiceProfile{ID: "voice", UserID: "user", SampleResourceID: "shared-audio"},
		&model.CharacterVoiceBinding{ID: "binding", AssetVersionID: "version", VoiceProfileID: "voice"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	if err := svc.PublishOfficialAsset(admin, "official"); err != nil {
		t.Fatal(err)
	}
	// 下架后保留已保存画布中的引用。仅关联个人角色不能让共享素材持续可读。
	canvas := model.CanvasProject{ID: "saved", UserID: "user", PayloadJSON: `{"nodes":[{"id":"card","type":"text","metadata":{"workflowKind":"character","officialAssetId":"official","officialCharacterSnapshot":` + snapshot + `}}]}`}
	teamCanvas := model.CanvasProject{ID: "team-saved", UserID: model.TeamContentKey("one"), PayloadJSON: canvas.PayloadJSON}
	ids := []string{"shared-image", "shared-audio"}
	for _, saved := range []*model.CanvasProject{&canvas, &teamCanvas} {
		if err := svc.repo.SaveCanvasWithSnapshot(saved, nil, nil, ids, time.Now(), 20, false); err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.UnpublishOfficialAsset(admin, "official"); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.SaveCanvasWithSnapshot(&canvas, nil, nil, ids, time.Now(), 20, false); err != nil {
		t.Errorf("existing canvas cannot retain character after unpublish: %v", err)
	}
	fresh := model.CanvasProject{ID: "new", UserID: canvas.UserID, PayloadJSON: canvas.PayloadJSON}
	if err := svc.repo.SaveCanvasWithSnapshot(&fresh, nil, nil, ids, time.Now(), 20, false); !errors.Is(err, repository.ErrCanvasHistoryResourceMissing) {
		t.Fatalf("new canvas should not inherit previously saved references: %v", err)
	}
	for _, id := range ids {
		if _, err := assets.ReferenceResource(svc.repo, "user", id); err != nil {
			t.Fatalf("owner %s: %v", id, err)
		}
		for _, owner := range []string{"other", model.TeamContentKey("two")} {
			if _, err := assets.ReferenceResource(svc.repo, owner, id); !errors.Is(err, gorm.ErrRecordNotFound) {
				t.Fatalf("unrelated owner %s, resource %s: %v", owner, id, err)
			}
		}
	}
	delivery, err := svc.PrepareResourceDelivery("user", "shared-audio", ResourceAccessOptions{Purpose: assets.PurposeDisplay}, "")
	if err != nil || delivery.Stream == nil {
		t.Fatalf("delivery: %+v, %v", delivery, err)
	}
	defer delivery.Stream.Body.Close()
	data, err := io.ReadAll(delivery.Stream.Body)
	if err != nil || string(data) != "audio-test" {
		t.Fatalf("voice content: %q %v", data, err)
	}
	canvas.PayloadJSON = `{"nodes":[]}`
	if err := svc.repo.SaveCanvasWithSnapshot(&canvas, nil, nil, nil, time.Now(), 20, false); err != nil {
		t.Fatal(err)
	}
	requests := []ResourceAccessRequest{{ResourceID: "shared-image"}, {ResourceID: "shared-audio"}}
	for _, owner := range []string{canvas.UserID, teamCanvas.UserID} {
		results, err := svc.ResourceAccessBatch(owner, requests)
		if err != nil || len(results) != len(requests) {
			t.Fatalf("batch for %s: %d results, %v", owner, len(results), err)
		}
		for i, item := range results {
			if owner == canvas.UserID {
				if item.Access != nil || item.Error == nil || item.Error.Code != http.StatusNotFound {
					t.Fatalf("removed reference %s: %+v", ids[i], item.Error)
				}
			} else if item.Error != nil || item.Access == nil || item.Access.ResourceID != ids[i] {
				t.Fatalf("team should retain %s independently: %+v", ids[i], item.Error)
			}
		}
	}
}

func TestOfficialResourceMatchesImportedAssetWhenMultipleCardsShareCover(t *testing.T) {
	svc, db := newProjectWorkbenchReadTestService(t)
	if err := db.AutoMigrate(&model.Resource{}, &model.OfficialAsset{}, &model.OfficialAssetImport{}); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for _, row := range []any{
		&model.Resource{ID: "cover", UserID: "admin", Kind: "image", Status: model.ResourceStatusReady},
		&model.OfficialAsset{ID: "a-character", ResourceID: "cover", MediaType: model.OfficialAssetMediaTypeEntity, Status: model.OfficialAssetStatusUnpublished, PublishedAt: &now},
		&model.OfficialAsset{ID: "b-image", ResourceID: "cover", MediaType: model.OfficialAssetMediaTypeImage, Status: model.OfficialAssetStatusUnpublished, PublishedAt: &now},
		&model.OfficialAsset{ID: "draft", ResourceID: "cover", MediaType: model.OfficialAssetMediaTypeImage, Status: model.OfficialAssetStatusDraft, PublishedAt: &now},
		&model.OfficialAsset{ID: "never-published", ResourceID: "cover", MediaType: model.OfficialAssetMediaTypeImage, Status: model.OfficialAssetStatusUnpublished},
		&model.OfficialAsset{ID: "deleted", ResourceID: "cover", MediaType: model.OfficialAssetMediaTypeEntity, Status: model.OfficialAssetStatusUnpublished, PublishedAt: &now, DeletedAt: &now},
		&model.OfficialAsset{ID: "partial", ResourceID: "other", MediaType: model.OfficialAssetMediaTypeEntity, Status: model.OfficialAssetStatusUnpublished, PublishedAt: &now, CharacterSnapshotJSON: `{"representations":[{"resourceId":"cover-long"}]}`},
		&model.OfficialAssetImport{ID: "project-import", OwnerID: "project", Scope: model.OfficialAssetImportScopeProject, OfficialAssetID: "b-image", AssetID: "project-image"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for owner, id := range map[string]string{"viewer": "b-image", "draft": "draft", "never-published": "never-published", "deleted": "deleted", "partial": "partial"} {
		official, err := svc.repo.OfficialAssetByID(id)
		if err != nil {
			t.Fatal(err)
		}
		asset, version, rep, err := buildImportedAsset(owner, *official, &model.Resource{})
		if err != nil {
			t.Fatal(err)
		}
		record := &model.OfficialAssetImport{ID: "import-" + owner, OwnerID: owner, Scope: model.OfficialAssetImportScopeLibrary, OfficialAssetID: id, AssetID: asset.ID}
		if err := svc.repo.CreateImportedLibraryAsset(asset, version, rep, record); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := assets.ReferenceResource(svc.repo, "viewer", "cover"); err != nil {
		t.Fatalf("previously imported cover: %v", err)
	}
	for _, owner := range []string{"other", model.TeamContentKey("viewer"), "project", "draft", "never-published", "deleted", "partial"} {
		if _, err := assets.ReferenceResource(svc.repo, owner, "cover"); !errors.Is(err, gorm.ErrRecordNotFound) {
			t.Fatalf("cover should be inaccessible to %s: %v", owner, err)
		}
	}
	if err := db.Delete(&model.OfficialAssetImport{}, "id = ?", "import-viewer").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := assets.ReferenceResource(svc.repo, "viewer", "cover"); !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("removed import: %v", err)
	}
}

func TestOfficialImportsRetainOnlyOriginalMediaAndActiveProjectLinks(t *testing.T) {
	svc, db := newMediaRecoveryTestService(t)
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	for _, row := range []any{
		&model.Project{ID: "project", UserID: "editor", Status: model.ProjectStatusActive},
		&model.Resource{ID: "original", UserID: admin.ID, Kind: "video", Status: model.ResourceStatusReady},
		&model.Resource{ID: "replacement", UserID: admin.ID, Kind: "video", Status: model.ResourceStatusReady},
		&model.OfficialAsset{ID: "clip", ResourceID: "original", MediaType: model.OfficialAssetMediaTypeVideo, Status: model.OfficialAssetStatusDraft, TagsJSON: `[]`},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := svc.PublishOfficialAsset(admin, "clip"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ImportOfficialAssetToLibrary("collector", "clip"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ImportOfficialAssetToProject("editor", "project", "clip"); err != nil {
		t.Fatal(err)
	}
	if err := svc.UnpublishOfficialAsset(admin, "clip"); err != nil {
		t.Fatal(err)
	}
	check := func(owner, id string, allowed bool) {
		t.Helper()
		resource, err := assets.ReferenceResource(svc.repo, owner, id)
		if allowed && (err != nil || resource == nil || resource.ID != id) {
			t.Errorf("%s lost imported %s: %v", owner, id, err)
		}
		if !allowed && !errors.Is(err, gorm.ErrRecordNotFound) {
			t.Errorf("%s should not have access to %s: %v", owner, id, err)
		}
	}
	check("collector", "original", true)
	check("editor", "original", true)
	check("project", "original", false)
	check(model.TeamContentKey("editor"), "original", false)
	replacement := "replacement"
	if _, err := svc.UpdateOfficialAsset(admin, "clip", UpdateOfficialAssetRequest{ResourceID: &replacement}); err != nil {
		t.Fatal(err)
	}
	record, err := svc.repo.ImportRecord(model.OfficialAssetImportScopeLibrary, "collector", "clip")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []any{
		&model.AssetVersion{ID: "second", AssetID: record.AssetID, Version: 2, Status: model.AssetVersionStatusConfirmed},
		&model.AssetRepresentation{ID: "second-main", TaskID: "second-task", AssetVersionID: "second", ResourceID: replacement, Role: "primary"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Model(&model.Asset{}).Where("id = ?", record.AssetID).Update("primary_version_id", "second").Error; err != nil {
		t.Fatal(err)
	}
	for _, owner := range []string{"collector", "editor"} {
		check(owner, "original", true)
		check(owner, replacement, false)
	}
	if err := db.Model(&model.Project{}).Where("id = ?", "project").Update("status", model.ProjectStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	check("editor", "original", false)
	if err := db.Model(&model.Project{}).Where("id = ?", "project").Update("status", model.ProjectStatusActive).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.Project{}).Where("id = ?", "project").Update("user_id", "other").Error; err != nil {
		t.Fatal(err)
	}
	check("editor", "original", false)
	check("other", "original", false)
	if err := db.Model(&model.Project{}).Where("id = ?", "project").Update("user_id", "editor").Error; err != nil {
		t.Fatal(err)
	}
	check("editor", "original", true)
	if err := db.Delete(&model.ProjectAssetLink{}, "project_id = ?", "project").Error; err != nil {
		t.Fatal(err)
	}
	check("editor", "original", false)
	check("collector", "original", true)
	if err := db.Model(&model.Resource{}).Where("id = ?", "original").Update("status", model.ResourceStatusPending).Error; err != nil {
		t.Fatal(err)
	}
	check("collector", "original", false)
	if err := db.Model(&model.Resource{}).Where("id = ?", "original").Update("status", model.ResourceStatusReady).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.Asset{}).Where("id = ?", record.AssetID).Update("status", model.AssetVersionStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	check("collector", "original", false)
}
