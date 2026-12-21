package outbound

import (
	"encoding/base64"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/outbound/outboundtest"
)

func TestPublicHTTPSMediaURLHostAndPort(t *testing.T) {
	for _, raw := range []string{
		"https://cdn.example.com/image.jpg?part=one%2Ftwo",
		"https://cdn.example.com.:443/image.jpg",
		"https://cdn.example.com:65535/image.jpg",
	} {
		if !IsPublicHTTPSMediaURL(raw) {
			t.Errorf("rejected %q", raw)
		}
	}
	for _, raw := range []string{
		"https://bad..example.com/one.png",
		"https://.example.com/one.png",
		"https://example.com../one.png",
		"https://example.com:/one.png",
		"https://example.com:0/one.png",
		"https://example.com:99999/one.png",
		"https://127.0.0.1:443/one.png",
	} {
		if IsPublicHTTPSMediaURL(raw) {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestOutboundTransportUsesEnvironmentProxyAndHonorsNoProxy(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://172.24.176.1:10808")
	t.Setenv("HTTPS_PROXY", "http://172.24.176.1:10808")
	t.Setenv("NO_PROXY", ".se7endot.top,100.64.0.0/10")
	transport := newOutboundTransport(resolveOutboundHost)

	proxiedRequest, _ := http.NewRequest(http.MethodGet, "https://api.mikoto.vip/v1/models", nil)
	proxyURL, err := transport.Proxy(proxiedRequest)
	if err != nil {
		t.Fatal(err)
	}
	wantProxy, _ := url.Parse("http://172.24.176.1:10808")
	if proxyURL == nil || proxyURL.String() != wantProxy.String() {
		t.Fatalf("proxy = %v, want %v", proxyURL, wantProxy)
	}

	directRequest, _ := http.NewRequest(http.MethodGet, "https://api.se7endot.top/v1/models", nil)
	proxyURL, err = transport.Proxy(directRequest)
	if err != nil {
		t.Fatal(err)
	}
	if proxyURL != nil {
		t.Fatalf("NO_PROXY request proxy = %v, want nil", proxyURL)
	}
}

func TestConfiguredProxyHostIsTrustedAsDeploymentEgress(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://172.24.176.1:10808")
	if !configuredProxyEndpoint("172.24.176.1", "10808") {
		t.Fatal("configuredProxyEndpoint() rejected the configured private proxy")
	}
	if configuredProxyEndpoint("172.24.176.2", "10808") || configuredProxyEndpoint("172.24.176.1", "5174") {
		t.Fatal("configuredProxyEndpoint() accepted an unrelated private address")
	}
	t.Setenv("HTTPS_PROXY", "https://172.24.176.2")
	if !configuredProxyEndpoint("172.24.176.2", "443") || configuredProxyEndpoint("172.24.176.2", "80") {
		t.Fatal("incorrect implicit HTTPS proxy port")
	}
}

func TestEnvironmentProxyIsOnlyTrustedForProxiedRequests(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	t.Setenv("REQUEST_METHOD", "")
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if !req.URL.IsAbs() || req.URL.Host != "upstream.invalid" {
			t.Error("received a direct request to the proxy endpoint")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer proxy.Close()
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "127.0.0.1")
	for _, client := range []*http.Client{OutboundHTTPClient(time.Second), CustomRelayHTTPClient(time.Second)} {
		resp, err := client.Get("http://upstream.invalid/v1")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent {
			t.Fatalf("environment proxy returned %d", resp.StatusCode)
		}
		if resp, err := client.Get(proxy.URL); err == nil {
			resp.Body.Close()
			t.Error("proxy configuration allowed an untrusted direct request")
		}
	}
}

func TestOutboundHTTPClientWithProxyFailsClosedForInvalidURL(t *testing.T) {
	client := OutboundHTTPClientWithProxy(time.Second, "ftp://127.0.0.1:1080")
	request, err := http.NewRequest(http.MethodGet, "https://example.com", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Do(request); err == nil || !strings.Contains(err.Error(), "渠道代理地址无效") {
		t.Fatalf("invalid proxy should fail closed, got %v", err)
	}
}

func TestOutboundHTTPClientWithProxyFallsBackForEmptyURL(t *testing.T) {
	client := OutboundHTTPClientWithProxy(time.Second, " \t")
	if client.Transport != outboundTransport {
		t.Fatal("empty proxy URL should use the global outbound transport")
	}
}

func TestNormalizeOutboundHeadersAllowsCustomUserAgent(t *testing.T) {
	headers, err := NormalizeOutboundHeaders([]OutboundHeader{{Name: "user-agent", Value: "Custom Gateway/2.0"}, {Name: "X-Gateway-Tenant", Value: "tenant-a"}})
	if err != nil {
		t.Fatal(err)
	}
	request, _ := http.NewRequest(http.MethodGet, "https://example.com", nil)
	ApplyOutboundHeaders(request, headers)
	ApplyDefaultOutboundHeaders(request)
	if got := request.Header.Get("User-Agent"); got != "Custom Gateway/2.0" {
		t.Fatalf("User-Agent = %q", got)
	}
	if got := request.Header.Get("X-Gateway-Tenant"); got != "tenant-a" {
		t.Fatalf("X-Gateway-Tenant = %q", got)
	}
}

func TestNormalizeOutboundHeadersRejectsUnsafeAndDuplicateValues(t *testing.T) {
	tests := [][]OutboundHeader{
		{{Name: "Authorization", Value: "Bearer attacker"}},
		{{Name: "X-Test", Value: "safe\r\ninjected: true"}},
		{{Name: "X-Test", Value: "one"}, {Name: "x-test", Value: "two"}},
	}
	for _, headers := range tests {
		if _, err := NormalizeOutboundHeaders(headers); err == nil {
			t.Fatalf("NormalizeOutboundHeaders(%#v) should fail", headers)
		}
	}
}

func TestDecodeRelayOutboundHeaders(t *testing.T) {
	raw := base64.StdEncoding.EncodeToString([]byte(`[{"name":"User-Agent","value":"Relay Agent"}]`))
	headers, err := DecodeRelayOutboundHeaders(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(headers) != 1 || headers[0].Name != "User-Agent" || headers[0].Value != "Relay Agent" {
		t.Fatalf("DecodeRelayOutboundHeaders() = %#v", headers)
	}
}

func TestApplyDefaultOutboundHeaders(t *testing.T) {
	request, err := http.NewRequest(http.MethodGet, "https://example.com", nil)
	if err != nil {
		t.Fatal(err)
	}
	ApplyDefaultOutboundHeaders(request)
	if got := request.Header.Get("User-Agent"); got != DefaultOutboundUserAgent {
		t.Fatalf("User-Agent = %q, want %q", got, DefaultOutboundUserAgent)
	}

	request.Header.Set("User-Agent", "custom-agent")
	ApplyDefaultOutboundHeaders(request)
	if got := request.Header.Get("User-Agent"); got != "custom-agent" {
		t.Fatalf("custom User-Agent = %q", got)
	}
}

func TestValidateOutboundURLRejectsPrivateHosts(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	for _, rawURL := range []string{"http://127.0.0.1:8080", "http://localhost:8080", "http://169.254.169.254/latest/meta-data"} {
		if _, err := ValidateOutboundURL(rawURL); err == nil {
			t.Fatalf("ValidateOutboundURL(%q) should fail", rawURL)
		}
	}
}

func TestValidateOutboundURLAllowsExplicitPrivateUpstreamOverride(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	if _, err := ValidateOutboundURL("http://127.0.0.1:8080"); err != nil {
		t.Fatalf("ValidateOutboundURL() error = %v", err)
	}
}

func TestValidateOutboundURLAllowsOnlyNamedPrivateUpstream(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	if _, err := ValidateOutboundURL("http://127.0.0.1:8080"); err != nil {
		t.Fatalf("ValidateOutboundURL() error = %v", err)
	}
	if _, err := ValidateOutboundURL("http://127.0.0.2:8080"); err == nil {
		t.Fatal("ValidateOutboundURL() should reject an unlisted private host")
	}
}

func TestSystemUpstreamPortGrant(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_MCP_ALLOWED_PRIVATE_HOSTS", "")
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:7892")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", srv.Listener.Addr().String())
	if _, err := ValidateOutboundURL(srv.URL); err != nil {
		t.Fatal(err)
	}
	client := OutboundHTTPClient(time.Second)
	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatal(resp.StatusCode)
	}
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	if _, err := ValidateOutboundURL(other.URL); err == nil {
		t.Fatal("allowed another loopback port")
	}
	if response, err := client.Get(other.URL); err == nil {
		response.Body.Close()
		t.Fatal("dialed another loopback port")
	}
	if _, err := ValidateCustomRelayURL(srv.URL); err == nil {
		t.Fatal("custom relay inherited a system port grant")
	}
	privateHTTPS := "https://" + srv.Listener.Addr().String()
	if _, err := ValidateCustomRelayURL(privateHTTPS); err == nil {
		t.Fatal("HTTPS relay inherited a system port grant")
	}
	if _, err := ValidateMCPURL(t.Context(), privateHTTPS); err == nil {
		t.Fatal("MCP inherited a system port grant")
	}
	if _, err := ValidateOutboundURLWithProxy(srv.URL, "http://127.0.0.1:7892"); err == nil {
		t.Fatal("channel proxy inherited a system port grant")
	}
	if err := ValidateOutboundHost("127.0.0.1"); err == nil {
		t.Fatal("host-only check inherited a system port grant")
	}
}

func TestSystemUpstreamPortGrantUsesLocalDNSAndDirectDial(t *testing.T) {
	outboundtest.DNS(t, [4]byte{127, 0, 0, 1}, "td.local.test")
	proxy := httptest.NewServer(http.NotFoundHandler())
	defer proxy.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	endpoint := net.JoinHostPort("td.local.test", u.Port())
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", endpoint)
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("REQUEST_METHOD", "")
	t.Setenv("NO_PROXY", "other.invalid")
	target := "http://" + endpoint
	if _, err := ValidateOutboundURL(target); err != nil {
		t.Fatal(err)
	}
	if _, err := ValidateOutboundURL("http://td.local.test:1"); err == nil {
		t.Fatal("accepted a private DNS address on another port")
	}
	if _, err := ValidateCustomRelayURL("https://" + endpoint); err == nil {
		t.Fatal("custom relay inherited a private DNS grant")
	}
	resp, err := OutboundHTTPClient(time.Second).Get(target)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("expected direct connection, got status %d", resp.StatusCode)
	}
}

func TestSystemUpstreamPortGrantRedirects(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1:5174,127.0.0.1:5175,127.0.0.1:80,127.0.0.2,[::1]:5174")
	client := OutboundHTTPClient(time.Second)
	const local = "http://127.0.0.1:5174"
	for _, tc := range []struct {
		name string
		from string
		to   string
		want bool
	}{
		{"same origin", local, local + "/next", true},
		{"IPv6 same origin", "http://[::1]:5174", "http://[::1]:5174/next", true},
		{"implicit default port", "http://127.0.0.1:80", "http://127.0.0.1", true},
		{"other granted port", local, "http://127.0.0.1:5175", false},
		{"other scheme", local, "https://127.0.0.1:5174", false},
		{"other granted host", local, "http://127.0.0.2:5174", false},
		{"public destination", local, "https://1.1.1.1", false},
		{"external redirect to grant", "https://1.1.1.1", local, false},
		{"ordinary redirect", "https://1.1.1.1", "https://8.8.8.8", true},
		{"legacy host grant", "http://127.0.0.2:5174", "http://127.0.0.2:5175", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original, _ := http.NewRequest(http.MethodGet, tc.from, nil)
			intermediate, _ := http.NewRequest(http.MethodGet, tc.from+"/first", nil)
			next, _ := http.NewRequest(http.MethodGet, tc.to, nil)
			if err := client.CheckRedirect(next, []*http.Request{original, intermediate}); (err == nil) != tc.want {
				t.Fatalf("allowed = %t, want %t, err = %v", err == nil, tc.want, err)
			}
		})
	}
}

func TestAllowedPrivateUpstreamHostUsesExactCaseInsensitiveMatch(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", " API.EXAMPLE.COM.,trusted.internal ")
	if !AllowedPrivateUpstreamHost("api.example.com") {
		t.Fatal("AllowedPrivateUpstreamHost() should allow exact normalized hostname")
	}
	if AllowedPrivateUpstreamHost("api.example.com.evil.test") {
		t.Fatal("AllowedPrivateUpstreamHost() should reject hostname suffix confusion")
	}
}

func TestValidateCustomRelayURLAllowsHTTPOnlyForExactPrivateAllowlist(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "true")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")
	if _, err := ValidateCustomRelayURL("http://127.0.0.1:8080/v1/models"); err == nil {
		t.Fatal("ValidateCustomRelayURL() should reject HTTP without an exact host allowlist")
	}
	if _, err := ValidateCustomRelayURL("https://127.0.0.1:8080/v1/models"); err == nil {
		t.Fatal("ValidateCustomRelayURL() should ignore the global private upstream override")
	}
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	for _, rawURL := range []string{
		"http://127.0.0.1:8080/v1/models",
		"https://127.0.0.1:8080/v1/models",
	} {
		if _, err := ValidateCustomRelayURL(rawURL); err != nil {
			t.Fatalf("ValidateCustomRelayURL(%q) error = %v", rawURL, err)
		}
	}
}

func TestValidateCustomRelayURLRejectsCredentialsAndFragment(t *testing.T) {
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1")
	for _, rawURL := range []string{
		"https://user:pass@127.0.0.1/v1/models",
		"https://127.0.0.1/v1/models#secret",
	} {
		if _, err := ValidateCustomRelayURL(rawURL); err == nil {
			t.Fatalf("ValidateCustomRelayURL(%q) should fail", rawURL)
		}
	}
}

func TestBlockedCustomRelayIPRejectsCarrierGradeNATAndReservedRanges(t *testing.T) {
	for _, value := range []string{"100.100.100.200", "192.0.2.10", "198.18.0.1", "2001:db8::1"} {
		if !blockedCustomRelayIP(net.ParseIP(value)) {
			t.Fatalf("blockedCustomRelayIP(%q) = false", value)
		}
	}
	if blockedCustomRelayIP(net.ParseIP("8.8.8.8")) {
		t.Fatal("blockedCustomRelayIP() rejected a public address")
	}
}

func TestCustomRelayHTTPClientDoesNotFollowRedirects(t *testing.T) {
	redirected := false
	destination := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		redirected = true
	}))
	defer destination.Close()
	source := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", destination.URL)
		w.WriteHeader(http.StatusFound)
	}))
	defer source.Close()

	client := CustomRelayHTTPClient(time.Second)
	client.Transport = source.Client().Transport
	if _, err := client.Get(source.URL); err == nil {
		t.Fatal("CustomRelayHTTPClient() should reject redirects")
	}
	if redirected {
		t.Fatal("redirect destination should not receive the request")
	}
}
