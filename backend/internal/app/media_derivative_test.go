package app

import (
	"bytes"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"testing"

	"yingce/backend/internal/model"
)

func TestLargeVideoPosterAndPlaybackUseOriginal(t *testing.T) {
	requireFFmpegTools(t)
	s, db := newMediaRecoveryTestService(t)
	source := &model.Resource{ID: "preview-large", UserID: "owner", Kind: "video", Provider: "local",
		MimeType: "video/mp4", ObjectKey: "large.mp4", Status: model.ResourceStatusReady, Size: 257 << 20}
	path := s.resourceObjectPath(source.ObjectKey)
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	writeTestVideo(t, path, 640, 360, nil)
	// 用稀疏的 free box 跨过原先的 256 MiB 边界，不改变音视频轨。
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.Write([]byte("\x00\x00\x00\x00free"))
	if closeErr := f.Close(); err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	if err := os.Truncate(path, source.Size); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(source).Error; err != nil {
		t.Fatal(err)
	}
	for _, edge := range []int{smallVideoPosterEdge, hdVideoPosterEdge} {
		data, err := s.videoPosterJPEG(t.Context(), source.UserID, source, "", edge)
		if err != nil {
			t.Fatal(err)
		}
		if cfg, err := jpeg.DecodeConfig(bytes.NewReader(data)); err != nil || cfg.Width != min(edge, 640) {
			t.Fatalf("width=%d err=%v", cfg.Width, err)
		}
	}
	if err := s.prepareResourceVideoPlayback(t.Context(), source); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Size() != source.Size || source.PlaybackStatus != model.PlaybackStatusReady {
		t.Fatal("playback must leave the original intact", err)
	}
}

func TestLargeImageThumbnailAndVision(t *testing.T) {
	requireFFmpegTools(t)
	s, _ := newMediaRecoveryTestService(t)
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewGray(image.Rect(0, 0, 7680, 4320))); err != nil {
		t.Fatal(err)
	}
	resource := &model.Resource{Kind: "image", MimeType: "image/png", Size: int64(data.Len()), ObjectKey: "8k.png"}
	if !resourceThumbnailEligible(resource) {
		t.Fatal("large image was excluded from thumbnail worker")
	}
	for _, edge := range []int{resourceThumbnailEdge, textModelImageMaxEdge} {
		input, original, err := s.imageProcessingSource(t.Context(), resource, io.NopCloser(bytes.NewReader(data.Bytes())), edge)
		if err != nil || !input.Compressed || input.Width != edge || original.Width != 7680 || original.Height != 4320 {
			t.Fatalf("edge=%d result=%dx%d err=%v", edge, input.Width, input.Height, err)
		}
	}
}

func TestMediaSourceRejectsShortAndLongReads(t *testing.T) {
	s, _ := newMediaRecoveryTestService(t)
	for _, length := range []int{7, 8, 9} {
		f, err := s.newMediaTemp(0)
		if err != nil {
			t.Fatal(err)
		}
		err = s.writeMediaSource(t.Context(), f, io.NopCloser(bytes.NewReader(make([]byte, length))), 8, 8)
		if (err == nil) != (length == 8) {
			t.Fatalf("length=%d err=%v", length, err)
		}
	}
}
