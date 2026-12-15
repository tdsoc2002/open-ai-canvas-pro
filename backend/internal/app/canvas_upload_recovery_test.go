package app

import (
	"testing"

	"yingce/backend/internal/model"
)

func TestRecoverCanvasUploadsFindsStoredResourceBeforeAssetWrite(t *testing.T) {
	svc, db := newProjectAssetLinkTestService(t)
	const uploadID = "abcdefghijklmnopqrstu"
	identity := "image:canvas-upload:canvas:node:" + uploadID
	resource := model.Resource{ID: "resource", UserID: "t:team", Kind: "image", Status: model.ResourceStatusPending, UploadKey: normalizedResourceUploadKey([]string{identity})}
	if err := db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	target := []CanvasUploadRecoveryTarget{{NodeID: "node", NodeType: "image", UploadID: uploadID}}
	results, err := svc.RecoverCanvasUploads("another-user", "canvas", target)
	if err != nil || len(results) != 0 {
		t.Fatalf("unexpected cross-workspace result: %+v, %v", results, err)
	}
	results, err = svc.RecoverCanvasUploads("t:team", "canvas", target)
	if err != nil || len(results) != 1 || results[0].State != "pending" || results[0].Resource != nil {
		t.Fatalf("pending upload: %+v, %v", results, err)
	}
	if err := db.Model(&resource).Update("status", model.ResourceStatusReady).Error; err != nil {
		t.Fatal(err)
	}
	results, err = svc.RecoverCanvasUploads("t:team", "canvas", target)
	if err != nil || len(results) != 1 || results[0].State != "ready" || results[0].Resource == nil || results[0].Resource.ID != resource.ID || results[0].AssetID != "" {
		t.Fatalf("stored upload without asset: %+v, %v", results, err)
	}
	results, err = svc.RecoverCanvasUploads("t:team", "other-canvas", target)
	if err != nil || len(results) != 0 {
		t.Fatalf("resource from another canvas: %+v, %v", results, err)
	}
}

func TestRecoverLegacyCanvasUploadRequiresUniqueMatchingWorkAsset(t *testing.T) {
	svc, db := newProjectAssetLinkTestService(t)
	if err := db.AutoMigrate(&model.CanvasProject{}); err != nil {
		t.Fatal(err)
	}
	project := model.CanvasProject{ID: "canvas", UserID: "t:team", PayloadJSON: `{"nodes":[{"id":"node","type":"image","metadata":{"fileUpload":"error","originalFileName":"image.png","bytes":123}}]}`}
	if err := db.Create(&project).Error; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"original", "different"} {
		resource := model.Resource{ID: id, UserID: project.UserID, Kind: "image", Status: model.ResourceStatusReady, Size: 123}
		if err := db.Create(&resource).Error; err != nil {
			t.Fatal(err)
		}
	}
	createAsset := func(id, resourceID string) {
		t.Helper()
		asset := model.Asset{ID: id, UserID: project.UserID, Kind: "image", Status: model.AssetVersionStatusConfirmed,
			PayloadJSON: `{"metadata":{"source":"canvas-upload","canvasId":"canvas","nodeId":"node","originalFileName":"image.png","resourceKey":"resource:` + resourceID + `","librarySaved":false}}`}
		if err := db.Create(&asset).Error; err != nil {
			t.Fatal(err)
		}
	}
	createAsset("first", "original")
	targets := []CanvasUploadRecoveryTarget{{NodeID: "node", NodeType: "image"}}
	results, err := svc.RecoverCanvasUploads(project.UserID, project.ID, targets)
	if err != nil || len(results) != 1 || results[0].AssetID != "first" || results[0].Resource.ID != "original" {
		t.Fatalf("legacy upload: %+v, %v", results, err)
	}
	createAsset("second", "different")
	results, err = svc.RecoverCanvasUploads(project.UserID, project.ID, targets)
	if err != nil || len(results) != 0 {
		t.Fatalf("ambiguous legacy uploads: %+v, %v", results, err)
	}
}
