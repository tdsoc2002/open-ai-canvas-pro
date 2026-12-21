package app

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"net/http"
	"net/http/httptest"
	"testing"

	"yingce/backend/internal/protocol"
)

func TestSynchronousProtocolImageRequiresCompleteData(t *testing.T) {
	allowLoopbackProviderTest(t)
	adapter := imageParameterTestAdapter(t, "openai-images", "openai-image")
	png := testPNG(t, 16, 16)
	truncated := png[:len(png)-12] // 去掉 IEND，文件签名和宽高仍然有效。
	if _, _, err := image.DecodeConfig(bytes.NewReader(truncated)); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"b64_json", "url", "binary"} {
		for _, complete := range []bool{false, true} {
			name, data := "truncated", truncated
			if complete {
				name, data = "complete", png
			}
			t.Run(source+"/"+name, func(t *testing.T) {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					switch r.URL.Path {
					case "/v1/images/generations":
						item := map[string]string{"b64_json": base64.StdEncoding.EncodeToString(data)}
						if source == "url" {
							item = map[string]string{"url": "http://" + r.Host + "/asset"}
						}
						w.Header().Set("Content-Type", "application/json")
						if err := json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{item}}); err != nil {
							t.Error(err)
						}
					case "/asset", "/v1/original":
						w.Header().Set("Content-Type", "image/jpeg")
						_, _ = w.Write(data)
					default:
						http.NotFound(w, r)
					}
				}))
				defer server.Close()
				input := canvasGenerationInput{Mode: "image", Prompt: "海边", Config: providerConfig{InterfaceType: "openai-image", Model: "gpt-image-2", BaseURL: server.URL}}
				var result map[string]any
				var err error
				if source == "binary" {
					result, err = finishProtocolAdapterResult(t.Context(), input, imageResultEndpoint{}, protocol.GenerationRequest{}, "upstream", nil, videoPollPolicy{})
				} else {
					result, err = runProtocolAdapterTask(t.Context(), input, adapter)
				}
				if !complete {
					if result != nil || !errors.Is(err, errInvalidArchivedImage) {
						t.Fatalf("truncated image was not rejected: %v", err)
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				item := result["images"].([]any)[0].(map[string]any)
				if item["mimeType"] != "image/png" || item["dataUrl"] != dataURL("image/png", png) {
					t.Fatal("original bytes or detected image type changed")
				}
			})
		}
	}
}
