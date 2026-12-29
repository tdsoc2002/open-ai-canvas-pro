package app

import (
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestCanvasTaskDeliveryReusesArchivedVideoPoster(t *testing.T) {
	requireFFmpegTools(t)
	nodes := strings.Replace(waitingCanvasNode, `"type":"image"`, `"type":"video"`, 1)
	s, _, task, body := stagedDeliveryFixture(t, "video", 2, nodes)
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	outputs := archivedTaskOutputs(*task)
	if len(outputs) != 2 || outputs[0].PosterResourceID == "" || outputs[0].PosterResourceID == outputs[1].PosterResourceID {
		t.Fatalf("missing or shared video poster: %+v", outputs)
	}
	url, kind, poster := taskMediaPreviewWithPoster(task.ResultJSON, task.Type, task.UserID)
	if kind != "video" || url == poster || poster != workspaceResourceFileURL(task.UserID, outputs[0].PosterResourceID) {
		t.Fatal("task preview must use the first video's own poster")
	}
	if err := s.scanCanvasTaskDeliveries(t.Context(), task.CompletedAt.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	board, err := s.repo.CanvasProjectForUser(task.UserID, task.ProjectID)
	if err != nil {
		t.Fatal(err)
	}
	delivered, err := deliveryNodes(board.PayloadJSON)
	if err != nil {
		t.Fatal(err)
	}
	for i, id := range []string{"original", deliverySiblingID("video", task.ID, 1)} {
		m := delivered[id].Metadata
		key := "resource:" + outputs[i].PosterResourceID
		preview, _ := m["videoPreview"].(map[string]any)
		if preview["storageKey"] != key || m["storageKey"] != "resource:"+outputs[i].ResourceID {
			t.Fatal("poster not delivered with its source")
		}
		asset, err := s.repo.AssetForUser(task.UserID, generationMediaAssetID(task.ID, i))
		if err != nil {
			t.Fatal(err)
		}
		var payload struct {
			CoverURL string `json:"coverUrl"`
		}
		if err := json.Unmarshal([]byte(asset.PayloadJSON), &payload); err != nil || payload.CoverURL != workspaceResourceFileURL(task.UserID, outputs[i].PosterResourceID) {
			t.Fatal("asset cover must match the delivered poster", err)
		}
		versions, _ := json.Marshal(m["mediaVersions"])
		if !strings.Contains(string(versions), key) {
			t.Fatal("media version lost the poster")
		}
		r, err := s.EnsureResourceVideoPoster(t.Context(), task.UserID, outputs[i].ResourceID)
		if err != nil || r.ID != outputs[i].PosterResourceID || r.Width > 400 || r.Height > 400 {
			t.Fatal("on-demand access must reuse the archived poster", err)
		}
	}
	swapped := *task
	swapped.ResultJSON = strings.ReplaceAll(task.ResultJSON, outputs[0].PosterResourceID, outputs[1].PosterResourceID)
	checked, err := canvasDeliveryOutputs(s.repo, swapped)
	if err != nil || len(checked) != 2 || checked[0].preview != nil || checked[1].preview == nil {
		t.Fatal("poster may only be used for its own video", err)
	}
}

func TestTaskMediaPreviewUsesTeamWorkspace(t *testing.T) {
	task := model.Task{
		UserID: model.TeamContentKey("studio"), Type: "canvas_video",
		ResultJSON: `{"video":{"storageKey":"resource:clip","videoPreview":{"storageKey":"resource:poster"}}}`,
	}
	summary := taskSummaryForOutput(task)
	if summary.PreviewURL != "/api/teams/studio/workspace/resources/clip/file" || summary.PreviewPosterURL != "/api/teams/studio/workspace/resources/poster/file" {
		t.Fatalf("unexpected workspace URLs: %s, %s", summary.PreviewURL, summary.PreviewPosterURL)
	}
}

func TestTaskMediaPreviewKeepsOriginalOnMissingVideo(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	task := seedMediaTask(t, db, providerConfig{})
	resource := &model.Resource{
		ID: "large", UserID: task.UserID, Status: model.ResourceStatusReady,
		Kind: "video", MimeType: "video/mp4", Size: 257 << 20, Provider: "local", ObjectKey: "missing.mp4",
	}
	item := mediaCheckpointItem{ResourceID: resource.ID}
	s.prepareTaskMediaPreview(t.Context(), task, &item, resource, "")
	output := taskMediaResourceOutput(task.UserID, resource, item)
	if output["storageKey"] != "resource:large" || output["videoPreview"] != nil {
		t.Fatal("poster failure must not replace or remove the original")
	}
	var warnings int64
	if err := db.Model(&model.TaskLog{}).Where("task_id = ? AND level = ?", task.ID, "warn").Count(&warnings).Error; err != nil || warnings == 0 {
		t.Fatal("missing preview warning", err)
	}
}

func TestTaskAudioWaveformRetainsSilence(t *testing.T) {
	requireFFmpegTools(t)
	input := filepath.Join(t.TempDir(), "tone.wav")
	if err := exec.Command("ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.5", "-af", "apad=whole_dur=1", input).Run(); err != nil {
		t.Fatal(err)
	}
	wave, err := taskAudioWaveform(t.Context(), input, 1000)
	if err != nil || len(wave) != 64 || wave[10] < 0.9 || wave[50] != 0 {
		t.Fatalf("invalid waveform %v: %v", wave, err)
	}
	data := taskMediaResourceOutput("owner", &model.Resource{Kind: "audio"}, mediaCheckpointItem{Waveform: wave})
	if data["waveformVersion"] != 2 || data["waveform"] == nil {
		t.Fatal("task result lost the waveform")
	}
}
