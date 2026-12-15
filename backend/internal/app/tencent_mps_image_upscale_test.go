package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"gorm.io/gorm"
	"yingce/backend/internal/database"
	"yingce/backend/internal/imagebilling"
	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

func seedTencentMPSImageUpscaleChannel(t *testing.T, svc *Service, db *gorm.DB) (*model.User, model.ModelChannel) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", "tencent-mps.yingce-plugin"))
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := protocol.InspectPluginPackage(data)
	if err != nil {
		t.Fatal(err)
	}
	pkg.Manifest.Metadata.Enabled = true
	manifest, err := json.Marshal(pkg.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	adapters, err := protocol.LoadInstalledProviders(manifest, nil)
	if err != nil {
		t.Fatal(err)
	}
	registry, err := protocol.NewRegistry(adapters...)
	if err != nil {
		t.Fatal(err)
	}

	svc.pluginRuntime = &pluginRuntime{registry: registry}
	admin := &model.User{ID: "mps-admin", Username: "mps-admin", Role: model.UserRoleAdmin}
	if err := db.Create(admin).Error; err != nil {
		t.Fatal(err)
	}
	headers, err := EncodeOutboundHeadersJSON([]OutboundHeader{
		{Name: tencentMPSBucketHeader, Value: "test-output-1250000000"},
		{Name: tencentMPSRegionHeader, Value: "ap-guangzhou"},
	})
	if err != nil {
		t.Fatal(err)
	}
	channel := model.ModelChannel{
		ID: "mps-test", UserID: admin.ID, Scope: model.ChannelScopeSystem, Enabled: true, Name: "MPS",
		BaseURL: tencentMPSURL, APIFormat: "openai", APIKey: "fixture", SecretKey: "fixture", HeadersJSON: headers,
	}
	if err := db.Create(&channel).Error; err != nil {
		t.Fatal(err)
	}
	return admin, channel
}

func TestTencentMPSImageUpscaleAdminModelAndQuote(t *testing.T) {
	svc, db := newMediaRecoveryTestService(t)
	admin, channel := seedTencentMPSImageUpscaleChannel(t, svc, db)
	channelModel, err := svc.SaveAdminChannelModel(admin, channel.ID, "", ChannelModelRequest{
		ModelKey: "mps-upscale", Capability: "image", Protocol: tencentMPSImageUpscaleProtocol,
		CapabilityConfig: DefaultModelCapabilityConfig(tencentMPSImageUpscaleProtocol),
		PriceTiers: []ChannelModelPriceTierRequest{
			{Selector: map[string]string{"operation": imageUpscaleOperation, "multiple": "1.5"}, BillingMode: "fixed_request", UnitPriceMicrocredits: 1_000_000, PriceConfigured: true},
			{Selector: map[string]string{"operation": imageUpscaleOperation, "multiple": "2"}, BillingMode: "fixed_request", UnitPriceMicrocredits: 2_000_000, PriceConfigured: true},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	profile, err := DecodeModelCapabilityConfig(channelModel.CapabilityConfigJSON)
	if err != nil {
		t.Fatal(err)
	}
	if image := profile.Image; image.Processing != imageUpscaleOperation || len(image.Parameters) != 1 ||
		!image.Parameters[0].Accepts(1.5) || !image.Parameters[0].Accepts(2) || image.Parameters[0].Accepts(4) {
		t.Fatalf("unexpected upscale capability: %+v", image)
	}
	for _, choice := range []struct {
		multiple float64
		price    int64
	}{{1.5, 1_000_000}, {2, 2_000_000}} {
		quote, err := svc.QuoteChannelModel(admin.ID, ChannelModelQuoteRequest{
			ChannelID: channel.ID, ModelKey: channelModel.ModelKey,
			Intent: ModelRequestIntent{Capability: "image", Operation: imageUpscaleOperation, Inputs: map[string]int{"image": 1}, Options: map[string]any{"multiple": choice.multiple}},
		})
		if err != nil {
			t.Fatalf("quote for %g×: %v", choice.multiple, err)
		}
		if quote.AmountMicrocredits != choice.price {
			t.Fatalf("quote for %g× = %d, want %d", choice.multiple, quote.AmountMicrocredits, choice.price)
		}
	}
}

func TestTencentMPSImageUpscaleReservesQuotedOutputTierPostgres(t *testing.T) {
	svc, db := newProjectNameConflictPostgresService(t)
	conn, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	svc.dataDir = t.TempDir()
	admin, channel := seedTencentMPSImageUpscaleChannel(t, svc, db)
	channelModel, err := svc.SaveAdminChannelModel(admin, channel.ID, "", ChannelModelRequest{
		ModelKey: "mps-upscale", Capability: "image", Protocol: tencentMPSImageUpscaleProtocol,
		CapabilityConfig: DefaultModelCapabilityConfig(tencentMPSImageUpscaleProtocol),
		PriceTiers: []ChannelModelPriceTierRequest{{
			Selector: map[string]string{"operation": imageUpscaleOperation}, BillingMode: imagebilling.Mode, PriceConfigured: true,
			ImagePricing: &model.ImagePricing{OutputTiers: []model.ImagePriceTier{
				{MaxShortEdge: 1080, UnitPriceMicrocredits: 4_100_000},
				{MaxShortEdge: 1440, UnitPriceMicrocredits: 8_100_000},
				{MaxShortEdge: 4320, UnitPriceMicrocredits: 32_100_000},
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	const balance = int64(15_000_000)
	if err := db.Create(&model.CreditAccount{UserID: admin.ID, AvailableMicrocredits: balance}).Error; err != nil {
		t.Fatal(err)
	}
	var file bytes.Buffer
	if err := png.Encode(&file, image.NewGray(image.Rect(0, 0, 640, 854))); err != nil {
		t.Fatal(err)
	}
	source, _, err := svc.storeResource(admin.ID, "image", "source.png", "image/png", int64(file.Len()), 0, 0, 0, &file, nil, true)
	if err != nil {
		t.Fatal(err)
	}

	for _, choice := range []struct {
		multiple      float64
		width, height int
		price         int64
	}{{1.5, 960, 1281, 4_100_000}, {2, 1280, 1708, 8_100_000}} {
		quote, err := svc.QuoteChannelModel(admin.ID, ChannelModelQuoteRequest{
			ChannelID: channel.ID, ModelKey: channelModel.ModelKey, SourceImageResourceID: source.ID,
			Intent: ModelRequestIntent{Capability: "image", Operation: imageUpscaleOperation, Inputs: map[string]int{"image": 1}, Options: map[string]any{"multiple": choice.multiple}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if quote.AmountMicrocredits != choice.price || quote.ImageUpscale == nil || quote.ImageUpscale.ReservedAmountMicrocredits != choice.price || quote.ImageUpscale.OutputWidth != choice.width || quote.ImageUpscale.OutputHeight != choice.height {
			t.Fatalf("incorrect quote for %g×: %+v, dimensions: %+v", choice.multiple, quote, quote.ImageUpscale)
		}
		task, err := svc.CreateTask(admin.ID, CreateTaskRequest{Type: "canvas_image", Operation: imageUpscaleOperation, Prompt: "图片超分", Input: map[string]any{
			"mode":              "image",
			"config":            map[string]any{"channelId": channel.ID, "model": channelModel.ModelKey},
			"capabilityOptions": map[string]any{"multiple": choice.multiple},
			"referenceImages":   []any{map[string]any{"storageKey": "resource:" + source.ID}},
		}})
		if err != nil {
			t.Fatalf("could not submit %g× with enough credits for the quoted tier: %v", choice.multiple, err)
		}
		order, err := svc.repo.BillingOrder(task.BillingOrderID)
		if err != nil {
			t.Fatal(err)
		}
		if order.ReservedAmountMicrocredits != choice.price {
			t.Fatalf("reserved for %g× = %d, want %d", choice.multiple, order.ReservedAmountMicrocredits, choice.price)
		}
		usage := &model.ImageBillingUsage{InputImages: 1, Outputs: []model.ImageOutputUsage{{Width: int64(choice.width), Height: int64(choice.height)}}, Source: "provider_and_media"}
		if err := svc.repo.RecordImageBillingUsage(order.ID, usage); err != nil {
			t.Fatal(err)
		}
		if err := svc.repo.SettleBillingOrder(order.ID, ""); err != nil {
			t.Fatal(err)
		}
	}
	var account model.CreditAccount
	if err := db.First(&account, "user_id = ?", admin.ID).Error; err != nil {
		t.Fatal(err)
	}
	if account.AvailableMicrocredits != 2_800_000 || account.ReservedMicrocredits != 0 {
		t.Fatalf("unexpected balance after both orders settled: available=%d reserved=%d", account.AvailableMicrocredits, account.ReservedMicrocredits)
	}
}
