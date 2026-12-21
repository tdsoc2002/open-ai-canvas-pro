package app

import (
	"net/netip"
	"os"
	"runtime"
	"strings"
	"unicode"

	"yingce/backend/internal/model"
)

func useDevTDChannel(id string) bool {
	return id != "" && id == strings.TrimSpace(os.Getenv("CANVAS_DEV_TD_CHANNEL_ID"))
}

func devTDConnection(channel model.ModelChannel) (*model.ModelChannel, error) {
	if tack2aiCatalogTarget(channel.BaseURL, channel.APIFormat) == "" {
		return nil, BadAuthRequest("指定的开发渠道不是源点动力官方渠道")
	}
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("CANVAS_DEV_TD_BASE_URL")), "/")
	host, isHTTP := strings.CutPrefix(base, "http://")
	endpoint, err := netip.ParseAddrPort(host)
	if !isHTTP || err != nil || !endpoint.Addr().IsLoopback() || endpoint.Port() == 0 || !AllowedPrivateUpstreamHost(host) {
		return nil, BadAuthRequest("TD 开发网关必须使用已按端口放行的本机回环地址")
	}
	path := os.Getenv("CANVAS_DEV_TD_KEY_FILE")
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0) {
		return nil, BadAuthRequest("TD 开发网关密钥必须是仅当前用户可读的普通文件")
	}
	raw, err := os.ReadFile(path)
	key := strings.TrimSpace(string(raw))
	if err != nil || key == "" || strings.IndexFunc(key, unicode.IsSpace) >= 0 || strings.IndexFunc(key, unicode.IsControl) >= 0 {
		return nil, BadAuthRequest("无法读取 TD 开发网关专用密钥")
	}
	// 本地网关只使用单独配置的凭据，不能复用共享渠道的认证头或代理。
	channel.BaseURL, channel.APIKey = base, key
	channel.SecretKey, channel.ProxyURL, channel.HeadersJSON = "", "", ""
	return &channel, nil
}
