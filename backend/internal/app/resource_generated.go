// 生成结果（data URL / 远程地址）的持久化与远程下载。
//
// 远程下载经过出站地址校验（validateRemoteResourceURL），防止 SSRF。

package app

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"yingce/backend/internal/model"
)

func localObjectKey(userID string, kind string, fileName string, mimeType string, now time.Time) string {
	ext := resourceFileExtension(fileName, mimeType, kind)
	return path.Join("users", safeObjectSegment(userID), kind, now.Format("2006/01/02"), newID()+ext)
}

func (s *Service) persistGeneratedMediaResult(userID string, result map[string]interface{}) (map[string]interface{}, error) {
	return s.persistGeneratedMediaResultMode(userID, result, false, true)
}

func (s *Service) persistLegacyGeneratedMediaResult(userID string, result map[string]interface{}) (map[string]interface{}, error) {
	return s.persistGeneratedMediaResultMode(userID, result, true, false)
}

func (s *Service) persistGeneratedMediaResultMode(userID string, result map[string]interface{}, skipInvalidDataURL bool, enforceQuota bool) (map[string]interface{}, error) {
	if result == nil {
		return map[string]interface{}{}, nil
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var normalized map[string]interface{}
	if err := json.Unmarshal(encoded, &normalized); err != nil {
		return nil, err
	}
	value, err := s.persistGeneratedMediaValueMode(userID, normalized, skipInvalidDataURL, enforceQuota)
	if err != nil {
		return nil, err
	}
	return value.(map[string]interface{}), nil
}

func (s *Service) persistGeneratedMediaValue(userID string, value interface{}) (interface{}, error) {
	return s.persistGeneratedMediaValueMode(userID, value, false, true)
}

func (s *Service) persistGeneratedMediaValueMode(userID string, value interface{}, skipInvalidDataURL bool, enforceQuota bool) (interface{}, error) {
	switch item := value.(type) {
	case []interface{}:
		for index, child := range item {
			stored, err := s.persistGeneratedMediaValueMode(userID, child, skipInvalidDataURL, enforceQuota)
			if err != nil {
				return nil, err
			}
			item[index] = stored
		}
		return item, nil
	case map[string]interface{}:
		if raw := inlineMediaValue(item); raw != "" {
			mimeType, data, err := s.decodeDataURL(raw)
			if err != nil && !skipInvalidDataURL {
				return nil, err
			}
			if err == nil {
				kind := normalizeResourceKind("", mimeType)
				width, height := intValue(item["width"]), intValue(item["height"])
				if kind == "image" && (width <= 0 || height <= 0) {
					width, height = imageDimensions(data)
				}
				duration := int64(intValue(item["durationMs"]))
				if kind == "audio" {
					// Keep display metadata when measuring fails. Billing verifies the original independently.
					if measured, err := measureAudioReader(context.Background(), bytes.NewReader(data), int64(len(data))); err == nil && measured > 0 {
						duration = measured
						item["durationMs"] = duration
					}
				}
				resource, err := s.storeGeneratedFile(context.Background(), userID, kind, mimeType, int64(len(data)), width, height, duration, bytes.NewReader(data), enforceQuota)
				if err != nil {
					return nil, err
				}
				resourceURL := resourceFileURL(resource.ID)
				for _, key := range []string{"dataUrl", "content", "url", "coverUrl"} {
					if text, ok := item[key].(string); ok && (text == raw || strings.HasPrefix(text, "blob:")) {
						item[key] = resourceURL
					}
				}
				if _, ok := item["dataUrl"]; ok {
					item["dataUrl"] = resourceURL
				}
				item["url"] = resourceURL
				item["storageKey"] = "resource:" + resource.ID
				item["resourceId"] = resource.ID
				item["bytes"] = resource.Size
				item["mimeType"] = resource.MimeType
				item["width"] = resource.Width
				item["height"] = resource.Height
			}
		}
		for key, child := range item {
			stored, err := s.persistGeneratedMediaValueMode(userID, child, skipInvalidDataURL, enforceQuota)
			if err != nil {
				return nil, err
			}
			item[key] = stored
		}
		return item, nil
	default:
		return value, nil
	}
}

func inlineMediaValue(item map[string]interface{}) string {
	for _, key := range []string{"dataUrl", "content", "url", "coverUrl"} {
		if text, ok := item[key].(string); ok && (strings.HasPrefix(text, "data:image/") || strings.HasPrefix(text, "data:video/") || strings.HasPrefix(text, "data:audio/")) {
			return text
		}
	}
	return ""
}

func (s *Service) decodeDataURL(value string) (string, []byte, error) {
	header, encoded, ok := strings.Cut(value, ",")
	if !ok || !strings.HasPrefix(header, "data:") || !strings.HasSuffix(strings.ToLower(header), ";base64") {
		return "", nil, fmt.Errorf("%w：格式无效", errInvalidGeneratedDataURL)
	}
	mimeType := strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64")
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return "", nil, fmt.Errorf("%w：base64 解码失败：%v", errInvalidGeneratedDataURL, err)
	}
	return mimeType, data, nil
}

func intValue(value interface{}) int {
	switch number := value.(type) {
	case float64:
		return int(number)
	case int:
		return number
	case int64:
		return int(number)
	default:
		return 0
	}
}

func (s *Service) storeGeneratedFile(ctx context.Context, userID, kind, mimeType string, size int64, width, height int, duration int64, body io.Reader, enforceQuota bool) (*model.Resource, error) {
	var day string
	var err error
	if enforceQuota {
		day, err = s.reserveGeneratedResourceQuota(userID, size)
		if err != nil {
			return nil, err
		}
	}
	write := func(resource *model.Resource, setting ossSettingValue, reader io.Reader) (string, error) {
		return s.storeResourceObjectContext(ctx, resource, setting, reader)
	}
	resource, _, err := s.storeResourceWithWriter(userID, kind, "generated."+extensionFromMimeType(mimeType), mimeType, size, width, height, duration, body, nil, false, write)
	if err != nil {
		if enforceQuota {
			s.releaseUserUploadQuota(userID, day, size)
		}
		return nil, fmt.Errorf("生成内容写入资源存储失败：%w", err)
	}
	if enforceQuota {
		s.commitUserUploadQuota(userID, size)
	}
	return resource, nil
}

type remoteResourcePayload struct {
	file     *os.File
	fileName string
	mimeType string
	size     int64
}

func (p remoteResourcePayload) close() {
	_ = p.file.Close()
	_ = os.Remove(p.file.Name())
}

func (s *Service) downloadRemoteResource(ctx context.Context, rawURL string, maxBytes int64) (remoteResourcePayload, error) {
	parsed, err := validateRemoteResourceURL(rawURL)
	if err != nil {
		return remoteResourcePayload{}, err
	}
	downloadCtx, stall, stop := taskMediaDownloadContext(ctx)
	defer stop()
	req, err := http.NewRequestWithContext(downloadCtx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return remoteResourcePayload{}, err
	}
	resp, err := OutboundHTTPClient(0).Do(req)
	if err != nil {
		return remoteResourcePayload{}, remoteResourceDownloadError(downloadCtx, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return remoteResourcePayload{}, WrapAppError(http.StatusBadGateway, fmt.Sprintf("远程资源下载失败：HTTP %d", resp.StatusCode), nil)
	}
	name, mimeType, size, err := s.stageMediaResponse(resp, "", stall, maxBytes)
	if err != nil {
		return remoteResourcePayload{}, remoteResourceDownloadError(downloadCtx, err)
	}
	file, err := os.Open(s.mediaTempPath(name))
	if err != nil {
		_ = os.Remove(s.mediaTempPath(name))
		return remoteResourcePayload{}, err
	}
	fileName := path.Base(parsed.Path)
	if fileName == "" || fileName == "." || !strings.Contains(fileName, ".") {
		fileName = "resource." + extensionFromMimeType(mimeType)
	}
	return remoteResourcePayload{file: file, fileName: fileName, mimeType: mimeType, size: size}, nil
}

func remoteResourceDownloadError(ctx context.Context, err error) error {
	err = mediaDownloadError(ctx, err)
	var appErr *AppError
	var fileErr *os.PathError
	switch {
	case errors.As(err, &appErr):
		return appErr
	case errors.Is(err, context.Canceled):
		return context.Canceled
	case errors.Is(err, context.DeadlineExceeded):
		return WrapAppError(http.StatusGatewayTimeout, "远程资源下载超时，请检查地址是否可访问或稍后重试", err)
	case errors.Is(err, io.ErrUnexpectedEOF):
		return WrapAppError(http.StatusBadGateway, "远程文件下载不完整，请重新导入", err)
	case errors.As(err, &fileErr):
		return WrapAppError(http.StatusInternalServerError, "远程资源暂存失败，请检查服务器存储空间", err)
	default:
		return WrapAppError(http.StatusBadGateway, "远程资源下载失败，请检查地址是否可访问", err)
	}
}

func validateRemoteResourceURL(rawURL string) (*url.URL, error) {
	return ValidateOutboundURL(rawURL)
}

func extensionFromMimeType(mimeType string) string {
	if strings.Contains(mimeType, "png") {
		return "png"
	}
	if strings.Contains(mimeType, "jpeg") {
		return "jpg"
	}
	if strings.Contains(mimeType, "webp") {
		return "webp"
	}
	if strings.Contains(mimeType, "gif") {
		return "gif"
	}
	if strings.Contains(mimeType, "mp4") {
		return "mp4"
	}
	if strings.Contains(mimeType, "webm") {
		return "webm"
	}
	if strings.Contains(mimeType, "mpeg") {
		return "mp3"
	}
	if strings.Contains(mimeType, "wav") {
		return "wav"
	}
	return "bin"
}

func resourceFileExtension(fileName string, mimeType string, kind string) string {
	if ext := strings.ToLower(filepath.Ext(strings.TrimSpace(fileName))); ext != "" && ext != "." {
		return ext
	}
	cleanMimeType := strings.TrimSpace(strings.Split(mimeType, ";")[0])
	if extensions, err := mime.ExtensionsByType(cleanMimeType); err == nil && len(extensions) > 0 {
		return strings.ToLower(extensions[0])
	}
	switch kind {
	case "image":
		return ".png"
	case "video":
		return ".mp4"
	case "audio":
		return ".mp3"
	default:
		return ".bin"
	}
}

func imageDimensions(data []byte) (int, int) {
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return config.Width, config.Height
}
