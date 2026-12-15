package app

import (
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"yingce/backend/internal/model"
)

func TestMediaKitImageUpscaleQuoteUsesSourceFileAndVersionLimits(t *testing.T) {
	svc := &Service{dataDir: t.TempDir()}
	resource := &model.Resource{ObjectKey: "source.png", Status: model.ResourceStatusReady, Provider: "local"}
	path := svc.resourceObjectPath(resource.ObjectKey)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	encodeErr := png.Encode(file, image.NewGray(image.Rect(0, 0, 640, 854)))
	closeErr := file.Close()
	if encodeErr != nil || closeErr != nil {
		t.Fatalf("write test image: %v, %v", encodeErr, closeErr)
	}
	standard := "volcengine-mediakit-enhance-image-standard"
	professional := "volcengine-mediakit-enhance-image-professional"
	quote, err := svc.estimateImageUpscale("", resource, standard, 1.5)
	if err != nil || quote.OutputWidth != 960 || quote.OutputHeight != 1281 {
		t.Fatalf("expected the actual file dimensions scaled by 1.5, got %+v, %v", quote, err)
	}
	if _, err := svc.estimateImageUpscale("", resource, standard, 8.0); err == nil {
		t.Fatal("standard enhancement accepted output larger than 6144 pixels")
	}
	if _, err := svc.estimateImageUpscale("", resource, professional, 8.0); err != nil {
		t.Fatalf("professional enhancement rejected 6832-pixel output: %v", err)
	}
}
