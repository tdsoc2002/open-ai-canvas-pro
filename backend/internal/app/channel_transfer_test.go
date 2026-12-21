package app

import (
	"encoding/json"
	"strings"
	"testing"

	"yingce/backend/internal/model"
)

func seedTransferChannel(t *testing.T, svc *Service, admin *model.User) string {
	t.Helper()
	channel, err := svc.CreateSystemChannel(admin, ChannelRequest{
		Name: "迁移渠道", BaseURL: "https://8.8.8.8/v1", APIKey: "secret-api-key", SecretKey: "secret-sk",
		Headers: []OutboundHeader{{Name: "X-Token", Value: "secret-header"}}, ProxyURL: stringPtr("http://user:secret-proxy@8.8.4.4:8080"),
	})
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	if _, err := svc.SaveAdminChannelModel(admin, channel.ID, "", ChannelModelRequest{
		ModelKey: "gpt-test", DisplayName: "GPT Test", Icon: "OpenAI", Description: "说明", Capability: "text", Protocol: string(model.ChannelInterfaceChatCompletion),
		CapabilityConfig: DefaultModelCapabilityConfigForModel(string(model.ChannelInterfaceChatCompletion), "gpt-test"),
		PriceTiers:       []ChannelModelPriceTierRequest{{BillingMode: "fixed_request", UnitPriceMicrocredits: 120000, PriceConfigured: true, Enabled: &enabled}}, Enabled: &enabled,
	}); err != nil {
		t.Fatal(err)
	}
	return channel.ID
}

func TestExportSystemChannelsOmitsSecrets(t *testing.T) {
	svc, _ := newChannelModelTestService(t)
	svc.dataDir = channelTestDataDir(t)
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	seedTransferChannel(t, svc, admin)
	exported, err := svc.ExportSystemChannels(admin, nil)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := MarshalSystemChannelExport(exported)
	if err != nil {
		t.Fatal(err)
	}
	text := string(encoded)
	for _, secret := range []string{"secret-api-key", "secret-sk", "secret-header", "secret-proxy"} {
		if strings.Contains(text, secret) {
			t.Fatalf("export leaked %q: %s", secret, text)
		}
	}
	if len(exported.Channels) != 1 || len(exported.Channels[0].Models) != 1 || exported.Channels[0].Models[0].Icon != "OpenAI" || len(exported.Channels[0].Models[0].PriceTiers) != 1 {
		t.Fatalf("export = %s", text)
	}
	if _, err := svc.ExportSystemChannels(&model.User{ID: "u", Role: model.UserRoleUser}, nil); err == nil {
		t.Fatal("non-admin export accepted")
	}
}

func TestTack2AIExportProtocolMapsByCapability(t *testing.T) {
	tests := []struct {
		capability string
		want       string
	}{
		{"text", "tack2ai-chat"},
		{"image", "tack2ai-image"},
		{"video", "tack2ai-video"},
		{"audio", "tack2ai-audio"},
	}
	for _, test := range tests {
		got, release, err := tack2AIExportProtocol(test.capability, "legacy-provider", "model")
		if err != nil || got != test.want || release != "" {
			t.Fatalf("capability %q -> protocol=%q release=%q err=%v", test.capability, got, release, err)
		}
	}
}

func TestExportChannelModelMapsOnlyTack2AIChannels(t *testing.T) {
	item := model.ChannelModel{ModelKey: "seedance", ProviderModelKey: "seedance", Capability: "video", Protocol: model.ChannelInterfaceNewAPIChannel2, ProtocolRelease: "source-release"}
	exported, err := exportChannelModel(item, true)
	if err != nil {
		t.Fatal(err)
	}
	if exported.Protocol != "tack2ai-video" || exported.ProtocolRelease != "" {
		t.Fatalf("sourcepoint export = protocol %q release %q", exported.Protocol, exported.ProtocolRelease)
	}
	unchanged, err := exportChannelModel(item, false)
	if err != nil {
		t.Fatal(err)
	}
	if unchanged.Protocol != string(model.ChannelInterfaceNewAPIChannel2) || unchanged.ProtocolRelease != "source-release" {
		t.Fatalf("foreign export changed protocol = %#v", unchanged)
	}
}

func TestTack2AITransferPreservesSeedanceDraftProtocol(t *testing.T) {
	item := model.ChannelModel{ModelKey: "doubao-seedance-2-5-260628", Capability: "video", Protocol: tack2aiSeedanceTDProtocol, ProtocolRelease: "source-release"}
	exported, err := exportChannelModel(item, true)
	if err != nil || exported.Protocol != tack2aiSeedanceTDProtocol || exported.ProtocolRelease != "" {
		t.Fatalf("exported protocol %q release %q: %v", exported.Protocol, exported.ProtocolRelease, err)
	}
	imported, err := normalizeTack2AIImportedModel(SystemChannelExportChannel{BaseURL: "https://ai.tack2ai.cn/v1"}, exported)
	if err != nil || imported.Protocol != tack2aiSeedanceTDProtocol || imported.ProtocolRelease != "" {
		t.Fatalf("imported protocol %q release %q: %v", imported.Protocol, imported.ProtocolRelease, err)
	}
}

func TestNormalizeTack2AIImportedModel(t *testing.T) {
	channel := SystemChannelExportChannel{Name: "源点动力", BaseURL: "https://ai.tack2ai.cn"}
	item := SystemChannelExportModel{ChannelModelRequest: ChannelModelRequest{ModelKey: "wan3", Capability: "video", Protocol: "wan3", ProtocolRelease: "old-release"}}
	normalized, err := normalizeTack2AIImportedModel(channel, item)
	if err != nil {
		t.Fatal(err)
	}
	if normalized.Protocol != "tack2ai-video" || normalized.ProtocolRelease != "" {
		t.Fatalf("normalized import = protocol %q release %q", normalized.Protocol, normalized.ProtocolRelease)
	}
}

func TestTack2AIExportProtocolRejectsVideoProcessing(t *testing.T) {
	if protocol, _, err := tack2AIExportProtocol("video", "topaz-video", "topaz-starlight2.6"); err != nil || protocol != tack2aiTopazProtocol {
		t.Fatalf("expected dedicated Topaz protocol, got %q, %v", protocol, err)
	}
	if _, _, err := tack2AIExportProtocol("video", "other-video-upscale", "other-model"); err == nil || !strings.Contains(err.Error(), "不能转换为 tack2ai-video") {
		t.Fatalf("expected video processing rejection, got %v", err)
	}
}

func TestTack2AIExportProtocolRejectsUnknownCapability(t *testing.T) {
	if _, _, err := tack2AIExportProtocol("3d", "legacy-provider", "model"); err == nil || !strings.Contains(err.Error(), "没有对应的源点动力请求协议") {
		t.Fatalf("expected unknown capability rejection, got %v", err)
	}
}

func TestIsTack2AIChannel(t *testing.T) {
	if !isTack2AIChannel(model.ModelChannel{BaseURL: "https://AI.TACK2AI.CN/v1"}) {
		t.Fatal("official sourcepoint URL was not recognized")
	}
	if isTack2AIChannel(model.ModelChannel{BaseURL: "https://example.com", Name: "其他渠道"}) {
		t.Fatal("foreign channel was recognized as sourcepoint")
	}
	if isTack2AIChannel(model.ModelChannel{BaseURL: "https://ai.tack2ai.cn:8443"}) {
		t.Fatal("non-standard sourcepoint port was recognized")
	}
}

func TestImportSystemChannelsCreatesDisabledAndKeepsExistingSecrets(t *testing.T) {
	source, _ := newChannelModelTestService(t)
	source.dataDir = channelTestDataDir(t)
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	seedTransferChannel(t, source, admin)
	exported, err := source.ExportSystemChannels(admin, nil)
	if err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(exported)
	var payload SystemChannelExport
	if err := json.Unmarshal(encoded, &payload); err != nil {
		t.Fatal(err)
	}

	// 新环境：渠道新建为停用、无密钥，模型与价格档完整还原。
	target, _ := newChannelModelTestService(t)
	target.dataDir = channelTestDataDir(t)
	result, err := target.ImportSystemChannels(admin, payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.CreatedChannels) != 1 || result.SavedModels != 1 || len(result.Errors) != 0 {
		t.Fatalf("result = %#v", result)
	}
	channels, _ := target.repo.SystemChannels(true)
	if len(channels) != 1 || channels[0].Enabled || channels[0].APIKey != "" {
		t.Fatalf("imported channel = %#v", channels)
	}
	items, _ := target.repo.ChannelModels(channels[0].ID, true)
	if len(items) != 1 || items[0].Icon != "OpenAI" || items[0].Description != "说明" || len(items[0].PriceTiers) != 1 || items[0].PriceTiers[0].UnitPriceMicrocredits != 120000 {
		t.Fatalf("imported models = %#v", items)
	}

	// 已有环境：按名称合并，保留原有密钥，价格按文件更新。
	payload.Channels[0].Models[0].PriceTiers[0].UnitPriceMicrocredits = 200000
	result, err = source.ImportSystemChannels(admin, payload)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.UpdatedChannels) != 1 || len(result.Errors) != 0 {
		t.Fatalf("merge result = %#v", result)
	}
	existing, _ := source.repo.SystemChannels(true)
	if len(existing) != 1 {
		t.Fatalf("merge created duplicate channel: %#v", existing)
	}
	if err := source.decryptSystemChannelSecrets(&existing[0]); err != nil {
		t.Fatal(err)
	}
	if existing[0].APIKey != "secret-api-key" || !existing[0].Enabled {
		t.Fatalf("merge changed credentials or state: %#v", existing[0])
	}
	merged, _ := source.repo.ChannelModels(existing[0].ID, true)
	if len(merged) != 1 || merged[0].PriceTiers[0].UnitPriceMicrocredits != 200000 {
		t.Fatalf("merged models = %#v", merged)
	}

	if _, err := target.ImportSystemChannels(admin, SystemChannelExport{Format: "other", Version: 1}); err == nil {
		t.Fatal("foreign file accepted")
	}
}

func TestImportSystemChannelsPreservesWebsiteGroups(t *testing.T) {
	svc, _ := newChannelModelTestService(t)
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	format := "gemini"
	payload := SystemChannelExport{Format: SystemChannelExportFormat, Version: SystemChannelExportVersion, Channels: []SystemChannelExportChannel{
		{Name: "First key", WebsiteName: "Shared website", BaseURL: "https://8.8.8.8/v1beta", APIFormat: &format},
		{Name: "Second key", WebsiteName: "Shared website", BaseURL: "https://8.8.8.8/v1beta", APIFormat: &format},
	}}
	for attempt := 0; attempt < 2; attempt++ {
		result, err := svc.ImportSystemChannels(admin, payload)
		if err != nil || len(result.Errors) != 0 {
			t.Fatalf("import result=%+v err=%v", result, err)
		}
	}
	channels, err := svc.repo.SystemChannels(true)
	if err != nil || len(channels) != 2 {
		t.Fatalf("channels=%+v err=%v", channels, err)
	}
	if channels[0].WebsiteID == "" || channels[0].WebsiteID != channels[1].WebsiteID || channels[0].Enabled || channels[1].Enabled || channels[0].APIFormat != format || channels[1].APIFormat != format {
		t.Fatal("import did not preserve the disabled keys and shared connection")
	}
	sites, err := svc.repo.ChannelWebsites()
	if err != nil || len(sites) != 1 || sites[0].Name != "Shared website" {
		t.Fatalf("websites=%+v err=%v", sites, err)
	}
}
