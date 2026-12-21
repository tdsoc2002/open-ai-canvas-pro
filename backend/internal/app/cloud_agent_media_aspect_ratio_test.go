package app

import (
	"encoding/json"
	"errors"
	"testing"

	"gorm.io/gorm"
	"yingce/backend/internal/canvas/contract"
	"yingce/backend/internal/model"
)

func seedCloudAgentTack2AIRatioModel(t *testing.T, s *Service, db *gorm.DB) {
	t.Helper()
	var payload struct{ Data []tack2aiCatalogModel }
	if err := json.Unmarshal([]byte(tack2aiNewModels), &payload); err != nil {
		t.Fatal(err)
	}
	draft := s.parseTack2AICatalog("channel", payload.Data).drafts["future-tier-image"]
	if draft.config == "" {
		t.Fatal(draft.info.UnavailableReason)
	}
	// 目录默认 2K、16:9，只有 1K 有价，不能擅自回退到默认规格。
	const selector = `{"imageResolution":"1K"}`
	for _, row := range []any{
		&model.ChannelModel{ID: "ratio-cm", ChannelID: "channel", ModelKey: "ratio", ProviderModelKey: "future-tier-image", Capability: "image", Protocol: "tack2ai-image", CapabilityConfigJSON: draft.config, BillingMode: "fixed_request", PriceConfigured: true, Enabled: true},
		&model.ChannelModelPriceTier{ID: "ratio-tier", ChannelModelID: "ratio-cm", SelectorJSON: selector, SelectorKey: selector, BillingMode: "fixed_request", UnitPriceMicrocredits: 20_000, PriceConfigured: true, Enabled: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func TestCloudAgentTack2AIAspectRatioApproval(t *testing.T) {
	s, db, _ := agentMediaFixture(t)
	seedCloudAgentTack2AIRatioModel(t, s, db)
	run, state := agentMediaRun(t, s, cloudAgentMediaArgs{}, "request_approval")
	state.Calls[0].Function.Arguments = `{"mode":"image","channelId":"channel","channelModelKey":"ratio","prompt":"竖屏海报","size":"9:16","imageResolution":"1K","referenceNodeIds":[]}`
	if err := s.advanceCloudAgentTool(run, &state); err != nil {
		t.Fatal(err)
	}
	run, state = agentInterjectionState(t, s, run.ID)
	if run.Status != "waiting_approval" || state.Approval == nil || state.Approval.Prepared == nil {
		t.Fatalf("expected approval, status=%s failure=%s", run.Status, run.FailureMessage)
	}
	prepared := state.Approval.Prepared
	config, _ := prepared.Input["config"].(map[string]any)
	parameters, _ := config["imageParameters"].(map[string]any)
	if prepared.Quote.PriceTierID != "ratio-tier" || prepared.Quote.AmountMicrocredits != 20_000 || parameters["aspectRatio"] != "9:16" || config["imageResolution"] != "1K" || stringValue(config["size"]) != "" {
		t.Fatalf("wrong approved tier or frame: %v, %v", prepared.Quote, config)
	}
	req, plan, err := s.prepareCloudAgentMedia(run, &state, state.Approval.Call)
	if err != nil || plan.Prepared == nil || plan.Args.Size != "" || plan.Args.ImageParameters != `{"aspectRatio":"9:16"}` {
		t.Fatalf("approval lost the explicit ratio: %v", err)
	}
	req.creationPrepare = &creationTaskPreparation{}
	task, err := s.admitCloudAgentMediaTask("user", req)
	if err != nil || !cloudAgentPreparedSpecUnchanged(prepared, task) {
		t.Fatalf("approved option changed at readmission: %v", err)
	}
}

func TestCloudAgentTack2AIAspectRatioStrictAdmission(t *testing.T) {
	s, db, _ := agentMediaFixture(t)
	seedCloudAgentTack2AIRatioModel(t, s, db)
	a := cloudAgentMediaArgs{Mode: "image", ChannelID: "channel", ChannelModelKey: "ratio", Prompt: "海报", ReferenceNodeIDs: []string{}}
	run, state := agentMediaRun(t, s, a, "request_approval")
	for _, tc := range []struct {
		size, resolution string
		unpriced         bool
	}{
		{"18:32", "1K", false},
		{"900x1600", "1K", false},
		{"9:16", "2K", true},
	} {
		a.Size, a.ImageResolution = tc.size, tc.resolution
		req, plan, err := s.prepareCloudAgentMedia(run, &state, agentMediaCall(a))
		if err != nil {
			t.Fatal(err)
		}
		req.creationPrepare = &creationTaskPreparation{}
		task, err := s.admitCloudAgentMediaTask("user", req)
		if tc.unpriced {
			if GetModelErrorCode(err) != ErrCodeModelPriceNotConfigured {
				t.Errorf("unpriced tier: %v", err)
			}
			continue
		}
		if err == nil {
			err = applyCloudAgentResolvedMediaDefaults(&req, plan, task)
		}
		var fieldErr *cloudAgentFieldArgumentError
		if !errors.As(err, &fieldErr) || fieldErr.Field != "size" {
			t.Errorf("unsupported size %q: %v", tc.size, err)
		}
	}
}

func TestCloudAgentTack2AIAspectRatioDraftAndBindings(t *testing.T) {
	s, db, _ := agentMediaFixture(t)
	seedCloudAgentTack2AIRatioModel(t, s, db)
	a := cloudAgentMediaArgs{Mode: "image", ChannelID: "channel", ChannelModelKey: "ratio", Size: "9:16"}
	for _, tc := range []struct {
		stored, want string
		conflict     bool
	}{
		{`{"count":1}`, `{"aspectRatio":"9:16","count":1}`, false},
		{`{"aspectRatio":"9:16"}`, `{"aspectRatio":"9:16"}`, false},
		{`{"aspectRatio":"16:9"}`, `{"aspectRatio":"16:9"}`, true},
	} {
		args := a
		draft := contract.Options{ImageParameters: &tc.stored}
		applyCloudAgentMediaDraftOptions(&args, draft)
		err := s.normalizeCloudAgentImageOptions(&args, nil, draft)
		var fieldErr *cloudAgentFieldArgumentError
		if tc.conflict {
			if !errors.As(err, &fieldErr) || fieldErr.Field != "size" || args.Size != a.Size {
				t.Fatalf("existing ratio overwritten: %+v, %v", args, err)
			}
		} else if err != nil || args.Size != "" {
			t.Fatalf("ratio was not bound: %+v, %v", args, err)
		}
		if args.ImageParameters != tc.want {
			t.Fatalf("draft parameters changed: %q, want %q", args.ImageParameters, tc.want)
		}
	}
	item, err := s.repo.ChannelModelByKey("channel", "ratio")
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []string{"disabled", "coexisting-size"} {
		profile, err := DecodeModelCapabilityConfig(item.CapabilityConfigJSON)
		if err != nil {
			t.Fatal(err)
		}
		for index := range profile.Image.Parameters {
			p := &profile.Image.Parameters[index]
			if test == "disabled" && p.Name == "aspectRatio" {
				p.Enabled = tack2aiBool(false)
			}
			if test == "coexisting-size" && p.Name == "size" {
				p.Enabled, p.Values, p.Default = tack2aiBool(true), []any{"900x1600"}, "900x1600"
			}
		}
		if err := db.Model(&model.ChannelModel{}).Where("id = ?", item.ID).Update("capability_config_json", mustEncodeModelCapabilityConfig(t, profile)).Error; err != nil {
			t.Fatal(err)
		}
		args := a
		if err := s.normalizeCloudAgentImageOptions(&args, nil, contract.Options{}); err != nil || args.Size != a.Size || args.ImageParameters != "" {
			t.Fatalf("%s: size was incorrectly consumed: %+v, %v", test, args, err)
		}
	}
}

func TestCloudAgentTack2AIAspectRatioBatchRetry(t *testing.T) {
	image, _ := cloudAgentNodeCapabilityForType("image")
	s, db := agentMediaBatchFixture(t,
		map[string]any{"id": "i1", "type": "image", "title": "图片一", "metadata": image.Metadata("雨夜街道")},
		map[string]any{"id": "i2", "type": "image", "title": "图片二", "metadata": image.Metadata("屋顶")},
	)
	seedCloudAgentTack2AIRatioModel(t, s, db)
	args := map[string]any{"mode": "image", "channelId": "channel", "channelModelKey": "ratio", "size": "9:16", "imageResolution": "1K", "items": []map[string]any{{"nodeId": "i1"}, {"nodeId": "i2"}}}
	run, state := agentMediaBatchRun(t, s, args, 4)
	if err := s.advanceCloudAgentTool(run, &state); err != nil {
		t.Fatal(err)
	}
	run, state = agentMediaBatchState(t, s, run.ID)
	if state.Approval == nil || state.MediaBatch == nil || len(state.MediaBatch.Items) != 2 {
		t.Fatalf("batch did not reach approval: %s", run.FailureMessage)
	}
	const ratio = `{"aspectRatio":"9:16"}`
	approved, err := decodeCloudAgentMediaBatchArgs(state.Approval.Call.Function.Arguments)
	if err != nil || approved.Size != "" || approved.ImageParameters != ratio || approved.ImageResolution != "1K" || state.Calls[state.CallIndex].Function.Arguments != state.Approval.Call.Function.Arguments {
		t.Errorf("batch approval lost ratio: %+v, %v", approved, err)
	}
	for index, item := range state.MediaBatch.Items {
		var stored cloudAgentMediaArgs
		if err := json.Unmarshal([]byte(item.Arguments), &stored); err != nil || stored.Size != "" || stored.ImageParameters != ratio || stored.ImageResolution != "1K" {
			t.Fatalf("item did not retain approved parameters: %+v, %v", stored, err)
		}
		stored.Prompt = "重新生成海报"
		call, err := cloudAgentMediaBatchItemCall(state.MediaBatch.CallID, index, stored)
		if err != nil {
			t.Fatal(err)
		}
		probe := cloudAgentMediaBatchProbeState(&state)
		probe.Approval = &cloudAgentApproval{}
		req, _, err := s.prepareCloudAgentMedia(run, probe, call)
		if err != nil {
			t.Fatal(err)
		}
		req.creationPrepare = &creationTaskPreparation{}
		task, err := s.admitCloudAgentMediaTask("user", req)
		if err != nil {
			t.Fatal(err)
		}
		if hash, err := cloudAgentResolvedMediaSpecHash(task); err != nil || hash != item.SpecHash {
			t.Fatalf("retry changed approved specification: %v", err)
		}
	}
}

func TestCloudAgentTack2AIAspectRatioBatchKeepsDistinctDrafts(t *testing.T) {
	common := cloudAgentMediaArgs{ChannelID: "channel", ChannelModelKey: "ratio", BoundAspectRatio: "9:16", ImageParameters: `{"aspectRatio":"9:16"}`, ImageResolution: "1K"}
	for _, change := range []func(*cloudAgentMediaArgs){
		func(a *cloudAgentMediaArgs) { a.ChannelID = "other-channel" },
		func(a *cloudAgentMediaArgs) { a.ChannelModelKey = "other-model" },
		func(a *cloudAgentMediaArgs) { a.BoundAspectRatio = "" },
		func(a *cloudAgentMediaArgs) { a.ImageParameters = `{"aspectRatio":"9:16","count":1}` },
		func(a *cloudAgentMediaArgs) { a.ImageResolution = "2K" },
	} {
		second := common
		change(&second)
		prepared := []cloudAgentMediaBatchPrepared{{plan: &cloudAgentMediaPlan{Args: common}}, {plan: &cloudAgentMediaPlan{Args: second}}}
		args := cloudAgentMediaBatchArgs{Mode: "image", ChannelID: common.ChannelID, ChannelModelKey: common.ChannelModelKey, Size: "9:16"}
		if applyCloudAgentBatchAspectRatio(&args, prepared) || args.Size != "9:16" || args.ImageParameters != "" || args.ImageResolution != "" {
			t.Fatalf("distinct draft options propagated to the batch: %+v", second)
		}
	}
}
