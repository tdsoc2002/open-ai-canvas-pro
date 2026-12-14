package app

import (
	"context"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"
)

func TestRenderResourceVideoPosterProducesSmallJPEG(t *testing.T) {
	requireFFmpegTools(t)
	dir := t.TempDir()
	input, output := filepath.Join(dir, "source.mp4"), filepath.Join(dir, "poster.jpg")
	writeTestVideo(t, input, 1280, 720, nil)
	if err := renderResourceVideoPoster(context.Background(), input, output, smallVideoPosterEdge); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(output)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	config, err := jpeg.DecodeConfig(file)
	if err != nil || config.Width != 400 || config.Height != 225 {
		t.Fatalf("poster = %dx%d, err = %v; want 400x225 JPEG", config.Width, config.Height, err)
	}
}

func TestHDVideoPosterPreservesPortraitAndDoesNotUpscale(t *testing.T) {
	requireFFmpegTools(t)
	for _, size := range [][4]int{{900, 1600, 720, 1280}, {640, 360, 640, 360}} {
		dir := t.TempDir()
		input, output := filepath.Join(dir, "source.mp4"), filepath.Join(dir, "poster.jpg")
		writeTestVideo(t, input, size[0], size[1], nil)
		if err := renderResourceVideoPoster(t.Context(), input, output, hdVideoPosterEdge); err != nil {
			t.Fatal(err)
		}
		file, err := os.Open(output)
		if err != nil {
			t.Fatal(err)
		}
		config, err := jpeg.DecodeConfig(file)
		file.Close()
		if err != nil || config.Width != size[2] || config.Height != size[3] {
			t.Fatalf("poster = %dx%d, err = %v; want %dx%d", config.Width, config.Height, err, size[2], size[3])
		}
	}
}
