package handler

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/gin-gonic/gin"

	"yingce/backend/internal/logging"
)

func TestRelayRequestPreservesMediaAndBoundsMetadata(t *testing.T) {
	data := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0, 1, 255}, 32000))
	for _, field := range []string{"image", "prompt"} {
		source := `{"model":"test","` + field + `":"` + data + `"}`
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(source))
		c.Request.Header.Set("Content-Type", "application/json")
		payload, err := readRelayRequest(c, nil, "/images/edits", 1024)
		if field == "prompt" {
			if err == nil {
				payload.Close()
				t.Fatal("unbounded ordinary text")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		defer payload.Close()
		if !json.Valid(payload.Metadata) || len(payload.Metadata) >= 1024 || proxyRequestModel("application/json", payload.Metadata) != "test" {
			t.Fatal("invalid relay metadata")
		}
		raw, err := io.ReadAll(payload.Reader())
		if err != nil || string(raw) != source {
			t.Fatal("relay changed media bytes", err)
		}
	}
}

func TestRelayMultipartKeepsModelAfterFile(t *testing.T) {
	var raw bytes.Buffer
	w := multipart.NewWriter(&raw)
	file, err := w.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="image"; filename="input.png"`},
		"Content-Type":        {"image/png"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write(make([]byte, 128<<10)); err != nil {
		t.Fatal(err)
	}
	if err := w.WriteField("model", "image-model"); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(raw.Bytes()))
	c.Request.Header.Set("Content-Type", w.FormDataContentType())
	p, err := readRelayRequest(c, nil, "/images/edits", 4096)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	sent, err := io.ReadAll(p.Reader())
	if err != nil || !bytes.Equal(sent, raw.Bytes()) || proxyRequestModel(w.FormDataContentType(), p.Metadata) != "image-model" {
		t.Fatal("failed multipart replay or authorization", err)
	}
}

func TestMediaRelayEventStreamPreservesFrames(t *testing.T) {
	for _, length := range []int{512, 128 << 10} {
		frame := "data: {\"audio\":\"" + strings.Repeat("A", length) + "\"}\n\n"
		body := strings.Repeat(frame, 6) + "data: [DONE]\n\n"
		response := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(response)
		c.Request = httptest.NewRequest(http.MethodPost, "/", nil)
		resp := &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}
		meta, err := streamMediaEvents(c, nil, resp, 1024, "")
		if err != nil || response.Body.String() != body || len(meta) > 1024 || !bytes.Contains(meta, []byte("[DONE]")) {
			t.Fatalf("frame=%d, metadata=%d err=%v", length, len(meta), err)
		}
	}
}

func TestIncompleteRelayDoesNotReturnSuccess(t *testing.T) {
	router := gin.New()
	router.Use(logging.Recovery())
	router.GET("/", func(c *gin.Context) {
		resp := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"video/mp4"}}, ContentLength: 10, Body: io.NopCloser(strings.NewReader("short"))}
		writeCustomRelayResponse(c, nil, resp, "", 128, true)
	})
	defer func() {
		if recover() != http.ErrAbortHandler {
			t.Fatal("truncated content must abort the HTTP stream")
		}
	}()
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
}

func TestRelayMediaHTTPCompletion(t *testing.T) {
	const size = 64 << 10
	for _, tc := range []struct {
		name   string
		length int64
		broken bool
	}{
		{"known-short", 2 * size, true},
		{"unknown-interrupted", -1, true},
		{"unknown-complete", -1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			router := gin.New()
			router.Use(logging.Recovery())
			router.GET("/", func(c *gin.Context) {
				var body io.Reader = strings.NewReader(strings.Repeat("x", size))
				if tc.broken && tc.length < 0 {
					body = io.MultiReader(body, iotest.ErrReader(io.ErrUnexpectedEOF))
				}
				resp := &http.Response{StatusCode: http.StatusOK, ContentLength: tc.length, Body: io.NopCloser(body)}
				if err := streamRelayMedia(c, resp, "video/mp4"); err != nil {
					relayBodyFailure(c)
				}
			})
			server := httptest.NewServer(router)
			defer server.Close()
			resp, err := server.Client().Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			n, err := io.Copy(io.Discard, resp.Body)
			if resp.StatusCode != http.StatusOK || n == 0 || (tc.broken && err == nil) || (!tc.broken && (err != nil || n != size)) {
				t.Fatalf("status=%d bytes=%d read error=%v", resp.StatusCode, n, err)
			}
		})
	}
}

func TestCustomStreamSignalsOversize(t *testing.T) {
	response := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(response)
	c.Request = httptest.NewRequest(http.MethodPost, "/", nil)
	resp := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/event-stream"}}, Body: io.NopCloser(strings.NewReader("data: too large\n\n"))}
	writeCustomRelayResponse(c, nil, resp, "secret", 5, false)
	if !strings.Contains(response.Body.String(), "event: error") || !c.IsAborted() {
		t.Fatal("oversized event stream ended silently")
	}
}
