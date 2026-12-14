package repository

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestTaskOutputAssetsPreferOriginalAndExcludeArchived(t *testing.T) {
	repo, db := newAssetLibraryTestRepository(t)
	if err := db.AutoMigrate(&model.Resource{}, &model.AssetVersion{}, &model.AssetRepresentation{}); err != nil {
		t.Fatal(err)
	}
	const payload = `{"data":{"storageKey":"resource:photo"},"metadata":{"taskId":"task"}}`
	for _, row := range []any{
		&model.Resource{ID: "photo", UserID: "owner", Kind: "image", Status: model.ResourceStatusReady},
		&model.Asset{ID: "original", UserID: "owner", Kind: "image", PayloadJSON: payload, PrimaryVersionID: "v1"},
		&model.Asset{ID: "copy", UserID: "owner", Kind: "image", PayloadJSON: payload},
		&model.AssetVersion{ID: "v1", AssetID: "original", Version: 1},
		&model.AssetRepresentation{ID: "link", TaskID: "task", ResourceID: "photo", AssetVersionID: "v1", Role: "output"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	expectAsset := func(want string) {
		t.Helper()
		results, err := repo.TaskOutputAssetsForUser("owner", []string{"task"}, []string{"photo"})
		if err != nil {
			t.Fatal(err)
		}
		if got := results[TaskOutputKey{TaskID: "task", ResourceID: "photo"}].ID; got != want {
			t.Fatalf("selected %q, want %q", got, want)
		}
	}
	expectAsset("original")
	if err := db.Model(&model.Asset{}).Where("id = ?", "original").Update("status", model.AssetVersionStatusArchived).Error; err != nil {
		t.Fatal(err)
	}
	expectAsset("")
	asset, err := repo.TaskOutputAssetForUser("owner", "task", "photo")
	if err != nil || asset.ID != "original" || asset.Status != model.AssetVersionStatusArchived {
		t.Fatalf("explicit save must still resolve original: %+v, %v", asset, err)
	}
	if err := db.Model(&model.Asset{}).Where("id = ?", "original").Updates(map[string]any{"status": model.AssetVersionStatusConfirmed, "primary_version_id": "v2"}).Error; err != nil {
		t.Fatal(err)
	}
	expectAsset("")
}
