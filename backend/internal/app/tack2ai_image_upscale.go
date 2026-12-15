package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

const (
	tack2aiImageUpscaleProtocol = "tack2ai-image-upscale"
	tack2aiKandinskyModel       = "kandinsky-image-upscale"
	tack2aiUpscaleMaxBytes      = 6 << 20
)

func fetchTack2AIUpscaleOffer(ctx context.Context, channel *model.ModelChannel) ([]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://ai.tack2ai.cn/v1/tools/models", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(channel.APIKey))
	req.Header.Set("Accept", "application/json")
	ApplyDefaultOutboundHeaders(req)
	resp, err := CustomRelayHTTPClient(20 * time.Second).Do(req)
	if err != nil {
		return nil, errors.New("读取源点动力媒体工具目录失败")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("源点动力媒体工具目录请求失败（HTTP %d）", resp.StatusCode)
	}
	var payload struct {
		Success bool `json:"success"`
		Data    []struct {
			Tool   string `json:"tool"`
			Prices []struct {
				Version string `json:"version"`
			} `json:"prices"`
		} `json:"data"`
	}
	const maxBytes = 1 << 20
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil || len(body) > maxBytes || json.Unmarshal(body, &payload) != nil || !payload.Success || payload.Data == nil {
		return nil, errors.New("源点动力媒体工具目录响应无效")
	}
	for _, offer := range payload.Data {
		if offer.Tool != tack2aiKandinskyModel {
			continue
		}
		available := make(map[string]bool, len(offer.Prices))
		for _, price := range offer.Prices {
			available[price.Version] = true
		}
		var values []any
		if available["2x"] {
			values = append(values, 2)
		}
		if available["4x"] {
			values = append(values, 4)
		}
		if len(values) > 0 {
			return values, nil
		}
	}
	return nil, errors.New("当前渠道 Key 未开放 Kandinsky 图片超清规格")
}

func tack2aiUpscaleCapability(multiples []any) *ModelCapabilityConfig {
	return &ModelCapabilityConfig{Version: 1, Image: &ImageCapabilityConfig{
		Parameters: []protocol.ImageParameter{{Name: "multiple", Enabled: ptr(true), Values: multiples}},
		References: ImageReferenceConfig{PromptMaxChars: 100, MaxImages: 1, MaxImageBytes: tack2aiUpscaleMaxBytes},
		Size:       ImageSizeConfig{Parameter: "none"},
		MaxOutputs: 1,
	}}
}
