package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"yingce/backend/internal/protocol"
)

const (
	tack2aiImageUpscaleProtocol = "tack2ai-image-upscale"
	tack2aiKandinskyModel       = "kandinsky-image-upscale"
	tack2aiUpscaleMaxBytes      = 6 << 20
)

func fetchTack2AIUpscaleOffer(catalogRequest *http.Request) ([]any, error) {
	// 媒体工具目录与模型目录使用同一个已校验的源和鉴权。
	req := catalogRequest.Clone(catalogRequest.Context())
	req.URL.Path = "/v1/tools/models"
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
