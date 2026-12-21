package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"yingce/backend/internal/protocol"
)

// Opt-in only: this test makes two paid requests and never logs credentials or payloads.
func TestDDCatLiveImageRoundTrip(t *testing.T) {
	key := strings.TrimSpace(os.Getenv("DDCAT_SMOKE_API_KEY"))
	if key == "" {
		t.Skip("set DDCAT_SMOKE_API_KEY to explicitly enable paid live verification")
	}
	if err := runDDCatImageRoundTrip(t, "https://api.ddcat.pronhubcn.com/v1", key, os.Getenv("DDCAT_SMOKE_OUTPUT")); err != nil {
		t.Fatal(err)
	}
}

func TestDDCatLocalImageRoundTrip(t *testing.T) {
	allowLoopbackProviderTest(t)
	var source bytes.Buffer
	if err := jpeg.Encode(&source, image.NewRGBA(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	generated, edited := source.Bytes(), testPNG(t, 16, 16)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer local-test" {
			t.Error("unexpected request method or authorization")
		}
		var result []byte
		switch calls.Add(1) {
		case 1:
			var input struct {
				Model, Prompt, Size string
				N                   int
				ResponseFormat      string `json:"response_format"`
			}
			if r.URL.Path != "/v1/images/generations" || json.NewDecoder(r.Body).Decode(&input) != nil ||
				input.Model != "gpt-image-2.5" || !strings.Contains(input.Prompt, "blue ceramic cup") || input.Size != "1024x1024" {
				t.Error("invalid generation endpoint or payload")
			}
			if input.N != 1 || input.ResponseFormat != "b64_json" {
				t.Error("generation must request one Base64 image")
			}
			result = generated
		case 2:
			if r.URL.Path != "/v1/images/edits" || r.ParseMultipartForm(1<<20) != nil {
				t.Error("expected multipart image edit")
				return
			}
			defer r.MultipartForm.RemoveAll()
			if r.FormValue("model") != "gpt-image-2.5" || !strings.Contains(r.FormValue("prompt"), "cup to red") || r.FormValue("size") != "1024x1024" {
				t.Error("unexpected edit fields")
			}
			if r.FormValue("n") != "1" || r.FormValue("response_format") != "b64_json" {
				t.Error("edit must request one Base64 image")
			}
			file, header, err := r.FormFile("image")
			if err != nil {
				t.Error(err)
				return
			}
			defer file.Close()
			if header.Header.Get("Content-Type") != "image/jpeg" || !strings.HasSuffix(header.Filename, ".jpeg") {
				t.Error("JPEG reference was mislabeled")
			}
			raw, err := io.ReadAll(file)
			if err != nil || !bytes.Equal(raw, generated) {
				t.Error("edit did not use the exact generated image")
			}
			result = edited
		default:
			t.Error("unexpected additional submission")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(result)}}})
	}))
	defer server.Close()
	dir := t.TempDir()
	if err := runDDCatImageRoundTrip(t, server.URL+"/v1", "local-test", dir); err != nil {
		t.Fatal(err)
	}
	for name, expected := range map[string][]byte{"generate.jpeg": generated, "edit.png": edited} {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || !bytes.Equal(raw, expected) {
			t.Errorf("%s missing or bytes differ from upstream", name)
		}
	}
}

func TestDDCatGatewayFailureStopsSubmission(t *testing.T) {
	allowLoopbackProviderTest(t)
	for _, mode := range []string{"generate", "edit"} {
		t.Run(mode, func(t *testing.T) {
			reference := base64.StdEncoding.EncodeToString(testPNG(t, 8, 8))
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if calls.Add(1) == 1 && mode == "edit" {
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprintf(w, `{"data":[{"b64_json":%q}]}`, reference)
					return
				}
				w.Header().Set("Content-Type", "text/html")
				w.WriteHeader(http.StatusBadGateway)
				io.WriteString(w, "<html><h1>502 Bad Gateway</h1><center>nginx</center></html>")
			}))
			defer server.Close()
			err := runDDCatImageRoundTrip(t, server.URL+"/v1", "local-test", "")
			var upstream providerHTTPError
			if !errors.As(err, &upstream) || upstream.StatusCode != http.StatusBadGateway ||
				!strings.HasPrefix(err.Error(), mode+" failed") || strings.Contains(err.Error(), "<html>") {
				t.Fatalf("expected %s HTTP 502 without gateway HTML, got %v", mode, err)
			}
			want := int32(1)
			if mode == "edit" {
				want = 2
			}
			if calls.Load() != want {
				t.Fatalf("got %d submissions, want %d", calls.Load(), want)
			}
		})
	}
}

func runDDCatImageRoundTrip(t *testing.T, baseURL, key, outputDir string) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Minute)
	defer cancel()
	input := canvasGenerationInput{
		Mode:   "image",
		Prompt: "A single blue ceramic cup on a plain white background, no text.",
		Config: providerConfig{BaseURL: baseURL, APIKey: key, Model: "gpt-image-2.5", InterfaceType: "openai-image", Size: "1:1", Count: "1"},
	}
	registry, err := protocol.NewRegistry(imageParameterTestAdapter(t, "openai-images", input.Config.InterfaceType))
	if err != nil {
		return err
	}
	ctx = withProtocolRegistry(ctx, registry)
	input.ImageCapability = DefaultImageCapabilityConfig(input.Config.InterfaceType, input.Config.Model)
	input.ImageCapability.ResponseFormat.Default = "b64_json"
	for _, mode := range []string{"generate", "edit"} {
		result, err := runImageTask(ctx, input)
		if err != nil {
			return fmt.Errorf("%s failed: %w", mode, err)
		}
		images, ok := result["images"].([]interface{})
		if !ok || len(images) != 1 {
			return fmt.Errorf("%s expected one image, got %d", mode, len(images))
		}
		item, ok := images[0].(map[string]interface{})
		if !ok {
			return fmt.Errorf("%s returned an invalid image result", mode)
		}
		dataURL := stringField(item, "dataUrl")
		_, encoded, ok := strings.Cut(dataURL, ",")
		if !ok {
			return fmt.Errorf("%s missing inline image", mode)
		}
		raw, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			return fmt.Errorf("%s returned invalid image base64", mode)
		}
		info, format, err := image.DecodeConfig(bytes.NewReader(raw))
		if err != nil {
			return fmt.Errorf("%s returned invalid image bytes: %w", mode, err)
		}
		if mode == "edit" && dataURL == input.ReferenceImages[0].DataURL {
			return errors.New("edit returned the original image unchanged")
		}
		t.Logf("%s: %s %dx%d, %d bytes", mode, format, info.Width, info.Height, len(raw))
		if outputDir != "" {
			if err := os.WriteFile(filepath.Join(outputDir, mode+"."+format), raw, 0600); err != nil {
				return err
			}
		}
		if mode == "generate" {
			input.ReferenceImages = []providerMedia{{Name: "reference." + format, Type: stringField(item, "mimeType"), DataURL: dataURL}}
			input.Prompt = "Change the blue cup to red. Keep the white background and composition."
		}
	}
	return nil
}
