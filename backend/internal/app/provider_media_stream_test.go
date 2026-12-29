package app

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"strings"
	"testing"

	"yingce/backend/internal/protocol"
)

func TestProviderMediaJSONStaging(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	ctx, cleanup := s.withProviderMedia(t.Context(), task.UserID, "image", 0)
	defer cleanup()
	m := ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	content := bytes.Repeat([]byte{255, 17, 64, 0}, 22000)
	encoded := strings.ReplaceAll(base64.StdEncoding.EncodeToString(content), "/", `\/`)
	src := `{"note":"test \"ok\"","data":[{"b64_json":"` + encoded + `"}],"usage":{"count":1}}`
	data, err := m.readMediaJSON(bufio.NewReaderSize(strings.NewReader(src), 65536), nil)
	if err != nil || len(data) > 1024 || !json.Valid(data) {
		t.Fatal("expected compact valid response", len(data), err)
	}
	var response imageResponse
	if err := json.Unmarshal(data, &response); err != nil {
		t.Fatal(err)
	}
	images, err := imageDataURLs(response)
	if err != nil {
		t.Fatal(err)
	}
	cp := &mediaCheckpoint{Mode: "image"}
	ref := protocol.MediaReference{DataURL: images[0]["dataUrl"]}
	if err := s.stageProtocolMediaReferences(ctx, task, cp, []protocol.MediaReference{ref}); err != nil {
		t.Fatal(err)
	}
	cleanup()
	got, err := os.ReadFile(s.mediaTempPath(cp.Items[0].TempName))
	if err != nil || !bytes.Equal(content, got) || cp.Items[0].Reference.DataURL != "" {
		t.Fatal("checkpoint did not take ownership of original bytes", err)
	}
}

func TestProviderAudioFramesAndFailureCleanup(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	ctx, cleanup := s.withProviderMedia(t.Context(), task.UserID, "audio", 0)
	defer cleanup()
	m := ctx.Value(providerMediaKey{}).(*providerMediaFiles)
	frame := bytes.Repeat([]byte{1, 2, 3, 4}, 16000)
	raw := "data: {\"data\":\"YQ==\"}\n" + `{"data":"` + base64.StdEncoding.EncodeToString(frame) + `"}{"usage":{"total":9}}` + "\ndata: [DONE]\n"
	reply, err := m.readAudioFrames(bufio.NewReaderSize(strings.NewReader(raw), 65536))
	if err != nil || !bytes.Contains(reply, []byte(`"total":9`)) {
		t.Fatal("lost frame usage", err)
	}
	var result struct{ Data string }
	if err := json.Unmarshal(reply, &result); err != nil {
		t.Fatal(err)
	}
	staged, ok := takeProviderMedia(ctx, result.Data)
	got, err := os.ReadFile(s.mediaTempPath(staged.name))
	if !ok || err != nil || !bytes.Equal(got, append([]byte("a"), frame...)) {
		t.Fatal("audio frame ordering changed", err)
	}
	for _, bad := range []string{`{"data":"YQ=="}{"code":500}`, `{"data":"` + strings.Repeat("a", 65536)} {
		if _, err := m.readAudioFrames(bufio.NewReaderSize(strings.NewReader(bad), 65536)); err == nil || len(m.files) != 0 {
			t.Fatal("partial audio published")
		}
	}
}

func TestMediaBudgetRejectsOverflow(t *testing.T) {
	dst := &mediaBudgetWriter{dst: io.Discard, remaining: 3}
	if n, err := dst.Write([]byte("abc")); err != nil || n != 3 {
		t.Fatal(n, err)
	}
	if n, err := dst.Write([]byte("x")); n != 0 || err == nil {
		t.Fatal("overflow accepted")
	}
}
