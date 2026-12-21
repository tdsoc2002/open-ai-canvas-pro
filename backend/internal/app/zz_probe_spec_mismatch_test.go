package app

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"yingce/backend/internal/model"
)

func probeMediaModels(t *testing.T) []model.ChannelModel {
	t.Helper()
	path := os.Getenv("PROBE_DB")
	if path == "" {
		t.Skip("set PROBE_DB to a SQLite channel model snapshot")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	source := url.URL{Scheme: "file", Path: filepath.ToSlash(abs), RawQuery: "mode=ro"}
	db, err := gorm.Open(sqlite.Open(source.String()), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var models []model.ChannelModel
	if err := db.Select("id, model_key, provider_model_key, protocol, capability, capability_config_json").
		Where("enabled = ? AND capability IN ?", true, []string{"image", "video"}).Order("id").Find(&models).Error; err != nil {
		t.Fatal(err)
	}
	if len(models) == 0 {
		t.Fatal("snapshot contains no enabled image or video models")
	}
	for i := range models {
		m := &models[i]
		if err := db.Select("selector_key, selector_json, provider_model_key").
			Where("channel_model_id = ? AND enabled = ?", m.ID, true).Order("selector_key").Find(&m.PriceTiers).Error; err != nil {
			t.Fatal(err)
		}
		if len(m.PriceTiers) == 0 {
			t.Fatalf("%s has no enabled price tiers", m.ModelKey)
		}
	}
	return models
}

type mediaProbeSpec struct {
	size, quality, resolution string
	duration                  int
}

func TestProbeSpecMismatch(t *testing.T) {
	images := []mediaProbeSpec{{"16:9", "", "", 0}, {"9:16", "high", "", 0}, {"16:9", "", "2k", 0}, {"1:1", "2k", "", 0}, {"1024x1024", "", "", 0}, {"16:9", "", "1k", 0}, {"3:4", "", "4k", 0}}
	videos := []mediaProbeSpec{{"16:9", "", "", 0}, {"9:16", "1080p", "", 10}, {"16:9", "720p", "", 5}, {"9:16", "", "", 8}, {"1280x720", "", "", 6}}
	for _, m := range probeMediaModels(t) {
		specs := images
		if m.Capability == "video" {
			specs = videos
		}
		for i, spec := range specs {
			t.Run(fmt.Sprintf("%s/%s/%d", m.Protocol, m.ModelKey, i), func(t *testing.T) {
				// The shared video fixture requests audio, which would mask size/duration errors.
				outcome := probeMediaAdmission(t, m, spec, nil)
				t.Logf("%s %s %s q=%s r=%s d=%d => %s", m.ModelKey, m.Capability, spec.size, spec.quality, spec.resolution, spec.duration, outcome)
			})
		}
	}
}

func probeMediaAdmission(t *testing.T, m model.ChannelModel, spec mediaProbeSpec, audio *bool) string {
	t.Helper()
	s, db, a := agentMediaFixture(t)
	// Only copy the model contract and selectors. All quotes use local test prices.
	m.ID, m.ChannelID, m.BillingMode, m.PriceConfigured, m.Enabled = "probe-cm", "channel", "fixed_request", true, true
	if err := db.Create(&m).Error; err != nil {
		t.Fatal(err)
	}
	for i, tier := range m.PriceTiers {
		tier.ID, tier.ChannelModelID, tier.BillingMode = fmt.Sprintf("pt-%d", i), m.ID, m.BillingMode
		tier.UnitPriceMicrocredits, tier.PriceConfigured, tier.Enabled = 10_000, true, true
		if err := db.Create(&tier).Error; err != nil {
			t.Fatal(err)
		}
	}
	a.Mode, a.ChannelModelKey, a.VideoGenerateAudio, a.ReferenceNodeIDs = m.Capability, m.ModelKey, audio, nil
	a.Prompt, a.Size, a.Quality, a.ImageResolution, a.Duration = "春日公园", spec.size, spec.quality, spec.resolution, spec.duration
	if m.Capability == "image" {
		a.NodeID, a.SourceNodeID = "img-probe", ""
	}
	run, _ := agentMediaRun(t, s, a, "request_approval")
	if err := s.advanceCloudAgentByID("user", run.ID); err != nil {
		t.Fatal(err)
	}
	run, state := agentInterjectionState(t, s, run.ID)
	var tasks, orders int64
	if err := db.Model(&model.Task{}).Where("type IN ?", []string{"canvas_image", "canvas_video"}).Count(&tasks).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.BillingOrder{}).Where("capability IN ?", []string{"image", "video"}).Count(&orders).Error; err != nil {
		t.Fatal(err)
	}
	if tasks != 0 || orders != 0 || state.MediaTaskID != "" {
		t.Fatalf("probe submitted work before approval: tasks=%d orders=%d", tasks, orders)
	}
	if run.Status == "waiting_approval" && state.Approval != nil {
		p := state.Approval.Prepared
		if p == nil || p.Quote.PriceTierID == "" || p.Quote.AmountMicrocredits != 10_000 {
			t.Fatal("missing prepared media quote")
		}
		return "approval"
	}
	if run.Status != "running" || state.Approval != nil || len(state.Canonical.Messages) == 0 {
		t.Fatalf("unexpected media admission outcome %s: %s", run.Status, run.FailureMessage)
	}
	last := state.Canonical.Messages[len(state.Canonical.Messages)-1]
	var result map[string]any
	if err := json.Unmarshal([]byte(stringValue(last["content"])), &result); err != nil {
		t.Fatal(err)
	}
	if last["role"] != "tool" || result["errorClass"] != "schema_error" || result["taskSubmitted"] != false {
		t.Fatalf("unexpected tool result: role=%v errorClass=%v reason=%v", last["role"], result["errorClass"], result["reason"])
	}
	return "repair " + stringValue(result["field"])
}

func TestMediaProbeSeparatesUnsupportedAudio(t *testing.T) {
	const key = "kling-video-v3-turbo"
	const protocol = "tencent-vod-vs"
	m := model.ChannelModel{ModelKey: key, Protocol: protocol, Capability: "video",
		CapabilityConfigJSON: mustEncodeModelCapabilityConfig(t, DefaultModelCapabilityConfigForModel(protocol, key)),
		PriceTiers:           []model.ChannelModelPriceTier{{SelectorKey: "{}", SelectorJSON: "{}"}},
	}
	spec := mediaProbeSpec{size: "16:9"}
	if got := probeMediaAdmission(t, m, spec, nil); got != "approval" {
		t.Fatalf("valid silent video: %s", got)
	}
	audio := true
	if got := probeMediaAdmission(t, m, spec, &audio); got != "repair videoGenerateAudio" {
		t.Fatalf("unsupported audio: %s", got)
	}
}
