package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yingce/backend/internal/model"
)

const mediaStagingTTL = 24 * time.Hour

// 单次结果下载的时限：上游慢但一直在传输时允许跑完，长时间收不到任何字节才判定卡住。
// 原来的固定 3 分钟总时限会让慢速结果服务器上的大图永远下载不完——每次重试都从零开始，
// 又在差不多同一位置超时。总时限仍有上限，避免一个下载长期占住有限的保存并发槽位。
var (
	mediaDownloadMaxDuration  = 15 * time.Minute
	mediaDownloadStallTimeout = 90 * time.Second
)

// errMediaDownloadStalled 包装 DeadlineExceeded，保证停滞与总超时一样按可重试的保存失败处理。
var errMediaDownloadStalled = fmt.Errorf("结果下载长时间没有进度：%w", context.DeadlineExceeded)

// mediaDownloadProgress 每收到一段数据就重置停滞计时。
type mediaDownloadProgress struct {
	reader io.Reader
	stall  *time.Timer
}

func (p mediaDownloadProgress) Read(buffer []byte) (int, error) {
	n, err := p.reader.Read(buffer)
	if n > 0 {
		p.stall.Reset(mediaDownloadStallTimeout)
	}
	return n, err
}

// mediaDownloadError 把停滞看门狗触发的取消还原成可识别的停滞错误；其他取消（任务租约失效、
// 服务停止）保持原样，不能被误判成上游问题。
func mediaDownloadError(ctx context.Context, err error) error {
	if cause := context.Cause(ctx); err != nil && errors.Is(cause, errMediaDownloadStalled) {
		return cause
	}
	return err
}

// mediaDownloadLogError 是写进请求明细的脱敏原因：不含地址与签名，只区分卡住、超时与其他失败。
func mediaDownloadLogError(err error) error {
	switch {
	case errors.Is(err, errMediaDownloadStalled):
		return errors.New("结果下载长时间没有进度")
	case errors.Is(err, context.DeadlineExceeded):
		return errors.New("结果下载超时")
	default:
		return errors.New("结果下载失败")
	}
}

// mediaStagingRetainedTTL 是未完成作品检查点仍引用的暂存文件的最长保留时间。
const mediaStagingRetainedTTL = 7 * 24 * time.Hour

// newMediaTemp creates a temporary media file without scanning other tasks.
func (s *Service) newMediaTemp(limit int64) (*os.File, error) {
	dir, err := s.prepareMediaStaging()
	if err != nil {
		return nil, err
	}
	file, err := os.CreateTemp(dir, "result-*")
	if err != nil {
		return nil, err
	}
	if limit > 0 {
		if err := file.Truncate(limit); err != nil {
			file.Close()
			os.Remove(file.Name())
			return nil, err
		}
	}
	return file, nil
}

func (s *Service) prepareMediaStaging() (string, error) {
	dir := filepath.Join(s.dataDir, "media-staging")
	return dir, os.MkdirAll(dir, 0700)
}

func (s *Service) cleanupMediaStaging() error {
	dir := filepath.Join(s.dataDir, "media-staging")
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var referenced func(string) bool
	var queuedVideos func(string) bool
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), "result-") || !entry.Type().IsRegular() {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		age := time.Since(info.ModTime())
		if age > mediaStagingTTL {
			if queuedVideos == nil {
				queuedVideos = s.referencedMediaStagingNames(time.Unix(0, 0), true)
			}
			name := strings.TrimSuffix(strings.TrimSuffix(entry.Name(), ".part"), ".resume")
			if queuedVideos(name) {
				continue
			}
			// 保存未完成的任务可能只剩这一份作品（上游地址已过期），在保留期内不清理。
			if referenced == nil && age <= mediaStagingRetainedTTL {
				referenced = s.referencedMediaStagingNames(time.Now().Add(-mediaStagingRetainedTTL), false)
			}
			if age > mediaStagingRetainedTTL || !referenced(entry.Name()) {
				if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
				continue
			}
		}
	}
	return nil
}

func (s *Service) stageInlineMedia(data []byte) (string, error) {
	if len(data) == 0 {
		return "", errors.New("上游返回空作品")
	}
	file, err := s.newMediaTemp(int64(len(data)))
	if err != nil {
		return "", err
	}
	_, err = file.Write(data)
	if err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(file.Name())
		return "", err
	}
	return filepath.Base(file.Name()), nil
}

func taskMediaDownloadContext(ctx context.Context) (context.Context, *time.Timer, func()) {
	deadlineCtx, cancelDeadline := context.WithTimeout(withProviderRequestKind(ctx, "download"), mediaDownloadMaxDuration)
	downloadCtx, cancelStalled := context.WithCancelCause(deadlineCtx)
	stall := time.AfterFunc(mediaDownloadStallTimeout, func() { cancelStalled(errMediaDownloadStalled) })
	return downloadCtx, stall, func() {
		stall.Stop()
		cancelStalled(nil)
		cancelDeadline()
	}
}

func (s *Service) downloadTaskMedia(ctx context.Context, config providerConfig, url, mode string, maxBytes int64) (name, mimeType string, err error) {
	downloadCtx, stall, stop := taskMediaDownloadContext(ctx)
	defer stop()
	req, err := http.NewRequestWithContext(downloadCtx, http.MethodGet, url, nil)
	if err != nil {
		return "", "", err
	}
	started := time.Now()
	statusCode := 0
	defer func() {
		// Signed paths and net/url errors can contain bearer credentials. Keep
		// the real error for retry classification, never in request logs.
		logged := req.Clone(req.Context())
		redactedURL := *req.URL
		redactedURL.Path, redactedURL.RawPath, redactedURL.RawQuery, redactedURL.Fragment = "/task-media", "", "", ""
		redactedURL.User = nil
		logged.URL = &redactedURL
		var safeErr error
		if err != nil {
			safeErr = mediaDownloadLogError(err)
		}
		recordProviderRequest(logged, started, statusCode, nil, safeErr)
	}()
	// 结果文件可能托管在渠道同域（sameProviderOrigin 时还带渠道鉴权），
	// 渠道配置了出站代理时下载必须走同一代理，否则配代理渠道的结果无法取回。
	proxyURL := ""
	if metadata, ok := ctx.Value(providerAnalyticsKey{}).(providerAnalyticsContext); ok {
		proxyURL = metadata.ProxyURL
	}
	if strings.TrimSpace(proxyURL) == "" && strings.TrimSpace(config.ChannelID) != "" {
		if ch, err := s.repo.SystemChannel(config.ChannelID); err == nil {
			proxyURL = ch.ProxyURL
		}
	}
	if _, err = ValidateOutboundURLWithProxy(url, proxyURL); err != nil {
		return "", "", err
	}
	if sameProviderOrigin(config.BaseURL, url) {
		applyProviderAuth(req, config)
		ApplyOutboundHeaders(req, config.Headers)
	}
	ApplyDefaultOutboundHeaders(req)
	// 客户端总时限与上下文一致；真正决定何时放弃的是停滞看门狗。
	response, err := OutboundHTTPClientWithProxy(mediaDownloadMaxDuration, proxyURL).Do(req)
	if err != nil {
		return "", "", mediaDownloadError(downloadCtx, err)
	}
	defer response.Body.Close()
	statusCode = response.StatusCode
	if statusCode < 200 || statusCode >= 300 {
		return "", "", providerHTTPError{StatusCode: statusCode, Status: response.Status, RetryAfter: parseRetryAfter(response.Header.Get("Retry-After"), time.Now())}
	}
	name, mimeType, err = s.stageTaskMedia(response, mode, stall, maxBytes, errProtocolVideoArchiveSize)
	return name, mimeType, mediaDownloadError(downloadCtx, err)
}

func (s *Service) stageTaskMedia(response *http.Response, mode string, stall *time.Timer, maxBytes int64, limitErr error) (name, mimeType string, err error) {
	var reader io.Reader = mediaDownloadProgress{reader: response.Body, stall: stall}
	if maxBytes > 0 {
		if response.ContentLength > maxBytes {
			return "", "", limitErr
		}
		reader = io.LimitReader(reader, maxBytes+1)
	}
	file, err := s.newMediaTemp(0)
	if err != nil {
		return "", "", err
	}
	defer func() {
		_ = file.Close()
		if err != nil {
			_ = os.Remove(file.Name())
		}
	}()
	size, err := io.Copy(file, reader)
	if err != nil {
		return "", "", err
	}
	if maxBytes > 0 && size > maxBytes {
		return "", "", limitErr
	}
	if size == 0 {
		return "", "", errors.New("生成文件为空")
	}
	if response.ContentLength >= 0 && size != response.ContentLength {
		return "", "", io.ErrUnexpectedEOF
	}
	if err = file.Truncate(size); err != nil {
		return "", "", err
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		return "", "", err
	}
	head := make([]byte, min(size, 512))
	if _, err = io.ReadFull(file, head); err != nil {
		return "", "", err
	}
	mimeType = normalizedMediaMimeType(response.Header.Get("Content-Type"), head)
	if mode == "audio" && mimeType == "application/ogg" {
		mimeType = "audio/ogg"
	}
	if !strings.HasPrefix(mimeType, mode+"/") {
		return "", "", errors.New("上游返回的内容不是有效的" + mode + "媒体")
	}
	if err = file.Sync(); err != nil {
		return "", "", err
	}
	if err = file.Close(); err != nil {
		return "", "", err
	}
	return filepath.Base(file.Name()), mimeType, nil
}

func (s *Service) protocolVideoStagingCapacity(userID string) (int64, error) {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return 0, err
	}
	storedLimit, err := s.storedFileLimit(userID, policy)
	if err != nil {
		return 0, err
	}
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	used, err := s.repo.UserStoredFileBytes(userID)
	if err != nil {
		return 0, err
	}
	remaining := storedLimit - used - s.pendingStorage[userID]
	if remaining <= 0 {
		return 0, StorageCapacityExceeded("账号文件容量不足，请清理素材或购买存储空间")
	}
	return remaining, nil
}

func mediaUploadKey(taskID string, index int) *string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("task-media:%s:%d", taskID, index)))
	key := hex.EncodeToString(sum[:])
	return &key
}

// storeTaskMediaFile 保存一份暂存作品。fallbackCause 非 nil 表示对象存储写入失败、
// 作品已兜底保存到本地并登记了补传任务。
func (s *Service) storeTaskMediaFile(task *model.Task, index int, path, mimeType, kind string, existing *model.Resource, allowLocalFallback bool) (resource *model.Resource, fallbackCause error, err error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, errors.New("暂存作品不是普通文件")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	info, err = file.Stat()
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, errors.New("暂存作品不是普通文件")
	}
	width, height := 0, 0
	durationMs := int64(0)
	if kind == "image" {
		config, _, err := image.DecodeConfig(file)
		if err != nil {
			// The standard library does not decode WebP/AVIF. Verify their
			// container signatures instead of trusting a response MIME header.
			head := make([]byte, 64)
			n, _ := file.ReadAt(head, 0)
			head = head[:n]
			webp := mimeType == "image/webp" && n >= 12 && string(head[:4]) == "RIFF" && string(head[8:12]) == "WEBP"
			avif := mimeType == "image/avif" && n >= 16 && string(head[4:8]) == "ftyp" && (strings.Contains(string(head[8:]), "avif") || strings.Contains(string(head[8:]), "avis"))
			if !webp && !avif {
				return nil, nil, fmt.Errorf("图片内容校验失败：%w", err)
			}
		}
		width, height = config.Width, config.Height
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return nil, nil, err
		}
	} else if kind == "audio" {
		durationMs, _ = measureAudioFile(path)
	} else if kind == "video" {
		if probed, probeErr := probeMediaFile(context.Background(), path); probeErr == nil {
			durationMs = probed.DurationMs
			width, height = probed.Width, probed.Height
		}
	}
	day, err := s.reserveGeneratedResourceQuota(task.UserID, info.Size())
	if err != nil {
		return nil, nil, err
	}
	committed := false
	defer func() {
		if !committed {
			s.releaseUserUploadQuota(task.UserID, day, info.Size())
		}
	}()
	writeObject := s.storeResourceObject
	if allowLocalFallback {
		writeObject = s.taskMediaObjectWriter(task, path, &fallbackCause)
	}
	if existing == nil {
		resource, _, err = s.storeResourceWithWriter(task.UserID, kind, "generated."+extensionFromMimeType(mimeType), mimeType, info.Size(), width, height, durationMs, file, mediaUploadKey(task.ID, index), false, writeObject)
	} else {
		// Reuse the same object key after a failed upload; no orphan per retry.
		resource = existing
		if resource.UserID != task.UserID || resource.Size != info.Size() || resource.MimeType != mimeType {
			return nil, nil, errors.New("恢复文件与原始资源不一致")
		}
		setting, settingErr := s.ossSettingForResourceRetry(task.UserID, resource)
		if settingErr != nil {
			return nil, nil, settingErr
		}
		if kind != "audio" || durationMs > 0 {
			resource.DurationMs = durationMs
		}
		if kind == "video" && width > 0 && height > 0 {
			resource.Width, resource.Height = width, height
		}
		resource.ETag, err = writeObject(resource, setting, file)
		if err == nil {
			resource.Status, resource.Error, resource.UpdatedAt = model.ResourceStatusReady, "", time.Now()
			err = s.saveResourceWithinStorageLimit(resource, "")
		} else {
			// 保留最近一次的存储错误，管理员排查时不必只看首次失败原因。
			resource.Status, resource.Error, resource.UpdatedAt = model.ResourceStatusFailed, err.Error(), time.Now()
			if saveErr := s.repo.SaveResource(resource); saveErr != nil {
				err = errors.Join(err, fmt.Errorf("记录资源失败状态失败：%w", saveErr))
			}
		}
	}
	if err != nil {
		return nil, nil, err
	}
	s.commitUserUploadQuota(task.UserID, info.Size())
	committed = true
	if existing != nil {
		s.recordActivity(task.UserID, "resource", 1)
		s.maybeStartPlaybackTranscode(resource)
	}
	return resource, fallbackCause, nil
}

// Cleanup is best effort only after durable completion. Expired leftovers are
// also collected by the periodic resource cleanup worker.
func (s *Service) cleanupMediaCheckpointFiles(task *model.Task) {
	checkpoint, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return
	}
	for _, item := range checkpoint.Items {
		if path := s.mediaTempPath(item.TempName); path != "" {
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				_ = s.log(task.UserID, task.ID, "warn", "清理作品暂存文件失败", "")
			}
		}
	}
}

// referencedMediaStagingNames 判断暂存文件是否仍被未完成的作品检查点引用。查询失败时
// 把所有文件都视为仍被引用：宁可多占暂存空间，也不删掉可能是唯一副本的作品。
func (s *Service) referencedMediaStagingNames(updatedSince time.Time, protocolVideoOnly bool) func(string) bool {
	names := map[string]bool{}
	afterID := ""
	for {
		tasks, err := s.repo.TasksWithPendingMediaCheckpoint(updatedSince, afterID, 500)
		if err != nil {
			slog.Warn("media staging reference query failed", "error", err)
			return func(string) bool { return true }
		}
		for index := range tasks {
			checkpoint, err := s.decodeMediaCheckpoint(&tasks[index])
			if err != nil {
				slog.Warn("media staging checkpoint unreadable", "task_id", tasks[index].ID)
				return func(string) bool { return true }
			}
			if !protocolVideoOnly || checkpoint.VideoResultTaskID != "" {
				for _, item := range checkpoint.Items {
					if item.TempName != "" {
						names[item.TempName] = true
					}
				}
			}
		}
		if len(tasks) < 500 {
			break
		}
		afterID = tasks[len(tasks)-1].ID
	}
	return func(name string) bool { return names[name] }
}
