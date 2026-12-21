package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"os"
	"os/exec"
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
	var referenced map[string]bool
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
			// 暂存文件可能是上游链接失效后的唯一原件。只按引用释放，不能按文件年龄覆盖保护。
			if referenced == nil {
				referenced, err = s.referencedMediaStagingNames(entries)
				if err != nil {
					return err
				}
			}
			name := strings.TrimSuffix(strings.TrimSuffix(entry.Name(), ".part"), ".resume")
			if !referenced[name] {
				if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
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

func (s *Service) publishMediaTemp(temp, name string) error {
	path := s.mediaTempPath(name)
	if err := os.Rename(s.mediaTempPath(temp), path); err != nil {
		return err
	}
	return syncProtocolVideoDirectory(filepath.Dir(path))
}

func stagedMediaMIMEType(path, mode string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	mimeType, err := detectUploadedMimeType(file)
	if err != nil {
		return "", err
	}
	if mode == "audio" && mimeType == "application/ogg" {
		mimeType = "audio/ogg"
	}
	if !strings.HasPrefix(mimeType, mode+"/") {
		return "", errors.New("暂存作品的文件类型与任务不一致")
	}
	return mimeType, nil
}

var errMediaObjectMissing = errors.New("原件不存在或与已记录的内容不一致")

func mediaFileDigest(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	hash := sha256.New()
	if _, err = io.Copy(hash, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// 交出唯一暂存副本前同步落盘，巡检已发布原件时只校验内容。
func (s *Service) verifyArchivedBytes(resource *model.Resource, digest string) error {
	if resource.Provider == "local" {
		path := s.resourceObjectPath(resource.ObjectKey)
		if err := s.verifyTaskMediaResource(resource.UserID, resource); err != nil {
			return err
		}
		file, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		err = file.Sync()
		_ = file.Close()
		if err != nil {
			return err
		}
		if err := syncProtocolVideoDirectory(filepath.Dir(path)); err != nil {
			return err
		}
	}
	return s.checkArchivedDigest(resource, digest)
}

func (s *Service) checkArchivedDigest(resource *model.Resource, digest string) error {
	if digest == "" {
		return errors.New("缺少原件摘要")
	}
	stream, err := s.openResourceRange(resource.UserID, resource, "")
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || classifyStorageError(err).Code == "NoSuchKey" {
			return errMediaObjectMissing
		}
		return err
	}
	defer stream.Body.Close()
	if stream.StatusCode != http.StatusOK {
		return errors.New("原件读取响应异常")
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(stream.Body, resource.Size+1))
	if err != nil {
		return err
	}
	if n != resource.Size || hex.EncodeToString(hash.Sum(nil)) != digest {
		return errMediaObjectMissing
	}
	return nil
}

func (s *Service) verifyTaskMediaResource(userID string, resource *model.Resource) error {
	if resource.Size <= 0 || resource.UserID != userID || resource.Status != model.ResourceStatusReady {
		return errors.New("作品资源记录无效")
	}
	var b [1]byte
	if resource.Provider == "local" {
		path := s.resourceObjectPath(resource.ObjectKey)
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return errMediaObjectMissing
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return errors.New("作品资源不是普通文件")
		}
		if info.Size() != resource.Size {
			return errMediaObjectMissing
		}
		file, err := os.Open(path)
		if err != nil {
			return err
		}
		defer file.Close()
		if _, err := io.ReadFull(file, b[:]); err != nil {
			return err
		}
		return nil
	}
	stream, err := s.openResourceRange(userID, resource, "bytes=0-0")
	if err != nil {
		if classifyStorageError(err).Code == "NoSuchKey" {
			return errMediaObjectMissing
		}
		return err
	}
	defer stream.Body.Close()
	if !(stream.StatusCode == http.StatusPartialContent && stream.ContentRange == fmt.Sprintf("bytes 0-0/%d", resource.Size) && stream.ContentLength == 1) &&
		!(stream.StatusCode == http.StatusOK && stream.ContentLength == resource.Size) {
		return errors.New("对象存储原件与资源记录大小不一致")
	}
	_, err = io.ReadFull(stream.Body, b[:])
	return err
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
	url, err = resolveProtocolResultMediaURL(config, url)
	if err != nil {
		return "", "", err
	}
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
	client, err := providerOutboundClient(req.URL, mediaDownloadMaxDuration, proxyURL)
	if err != nil {
		return "", "", err
	}
	if config.InterfaceType != tack2aiImageUpscaleProtocol && sameProviderOrigin(config.BaseURL, url) {
		applyProviderAuth(req, config)
		ApplyOutboundHeaders(req, config.Headers)
	}
	ApplyDefaultOutboundHeaders(req)
	// 客户端总时限与上下文一致；真正决定何时放弃的是停滞看门狗。
	response, err := client.Do(req)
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
		return "", "", fmt.Errorf("%w：生成文件为空", errProtocolResultNotReady)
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
		return "", "", fmt.Errorf("%w：上游未返回有效的%s媒体", errProtocolResultNotReady, mode)
	}
	if err = file.Sync(); err != nil {
		return "", "", err
	}
	if err = file.Close(); err != nil {
		return "", "", err
	}
	return filepath.Base(file.Name()), mimeType, nil
}

func (s *Service) protocolVideoStagingCapacity(userID string, replacementBytes int64) (int64, error) {
	// 修复时已有的资源行仍占用额度，只允许替换相同大小和摘要的原件。
	if replacementBytes > 0 {
		return replacementBytes, nil
	}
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

var errInvalidArchivedImage = errors.New("图片内容校验失败")

func inspectArchiveImage(file io.ReadSeeker, mimeType string) (int, int, error) {
	config, _, decodeErr := image.DecodeConfig(file)
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return 0, 0, err
	}
	if decodeErr == nil && config.Width > 0 && config.Height > 0 && config.Width <= resourceThumbnailSourcePixels/config.Height {
		if _, _, err := image.Decode(file); err != nil {
			return 0, 0, errInvalidArchivedImage
		}
		return config.Width, config.Height, nil
	}
	// AVIF 和大图在外部进程中解码，限制耗时和 Go 堆内存。
	if decodeErr != nil {
		var head [64]byte
		n, _ := io.ReadFull(file, head[:])
		if mimeType != "image/avif" || n < 16 || string(head[4:8]) != "ftyp" || !(strings.Contains(string(head[:n]), "avif") || strings.Contains(string(head[:n]), "avis")) {
			return 0, 0, errInvalidArchivedImage
		}
	}
	if original, ok := file.(*os.File); ok {
		return probeArchiveImageFile(original.Name())
	}
	// 只有内存中的同步结果需要给 ffmpeg 准备本地文件。
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return 0, 0, err
	}
	temp, err := os.CreateTemp("", "yingce-image-probe-*")
	if err != nil {
		return 0, 0, err
	}
	defer os.Remove(temp.Name())
	_, copyErr := io.Copy(temp, file)
	if err := errors.Join(copyErr, temp.Close()); err != nil {
		return 0, 0, err
	}
	return probeArchiveImageFile(temp.Name())
}

func probeArchiveImageFile(path string) (int, int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), mediaProbeTimeout)
	defer cancel()
	bin, err := exec.LookPath("ffmpeg")
	if err != nil {
		return 0, 0, err
	}
	if err = hideCommandWindow(exec.CommandContext(ctx, bin, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-i", path, "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-")).Run(); err != nil {
		if ctx.Err() != nil {
			return 0, 0, ctx.Err()
		}
		return 0, 0, errInvalidArchivedImage
	}
	info, err := probeMediaFile(ctx, path)
	if err != nil {
		return 0, 0, err
	}
	if info.Width <= 0 || info.Height <= 0 {
		return 0, 0, errInvalidArchivedImage
	}
	return info.Width, info.Height, nil
}

type taskMediaStorageOptions struct {
	allowLocalFallback    bool
	requireDecodableAudio bool
}

// fallbackCause 非 nil 表示对象存储写入失败，作品已保存在本地并登记了补传任务。
func (s *Service) storeTaskMediaFile(task *model.Task, index int, path, mimeType, kind string, existing *model.Resource, options taskMediaStorageOptions) (resource *model.Resource, fallbackCause error, err error) {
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
		width, height, err = inspectArchiveImage(file, mimeType)
		if err != nil {
			return nil, nil, err
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return nil, nil, err
		}
	} else if kind == "audio" {
		var measureErr error
		durationMs, measureErr = measureAudioFile(path)
		if measureErr != nil && options.requireDecodableAudio {
			return nil, nil, measureErr
		}
	} else if kind == "video" {
		probed, probeErr := probeMediaFile(context.Background(), path)
		if probeErr != nil {
			return nil, nil, probeErr
		}
		if probed.Width <= 0 || probed.Height <= 0 {
			return nil, nil, errInvalidArchivedVideo
		}
		durationMs = probed.DurationMs
		width, height = probed.Width, probed.Height
	}
	if existing != nil && existing.Status == model.ResourceStatusReady {
		// 修复已计入配额且确认不存在的同一原件，保持资源和存储位置不变。
		if existing.UserID != task.UserID || existing.Kind != kind || existing.Size != info.Size() || existing.MimeType != mimeType {
			return nil, nil, errors.New("恢复文件与原始资源不一致")
		}
		setting, err := s.ossSettingForResourceRetry(task.UserID, existing)
		if err != nil {
			return nil, nil, err
		}
		if _, err := s.storeResourceObject(existing, setting, file); err != nil {
			return nil, nil, err
		}
		return existing, nil, nil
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
	if options.allowLocalFallback {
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

func (s *Service) visitPendingMediaCheckpoints(userID string, visit func(string, *mediaCheckpoint)) error {
	afterID := ""
	for {
		tasks, err := s.repo.TasksWithPendingMediaCheckpoint(userID, afterID, 500)
		if err != nil {
			return err
		}
		for index := range tasks {
			checkpoint, err := s.decodeMediaCheckpoint(&tasks[index])
			if err != nil {
				return fmt.Errorf("任务 %s 的归档检查点不可读，暂停清理", tasks[index].ID)
			}
			visit(tasks[index].ID, checkpoint)
		}
		if len(tasks) < 500 {
			return nil
		}
		afterID = tasks[len(tasks)-1].ID
	}
}

func (s *Service) referencedMediaStagingNames(entries []os.DirEntry) (map[string]bool, error) {
	names := map[string]bool{}
	collect := func(_ string, checkpoint *mediaCheckpoint) {
		for _, item := range checkpoint.Items {
			if item.TempName != "" {
				names[item.TempName] = true
			}
		}
	}
	// 先读取本地记录，再读取数据库。导入时先提交数据库再删除记录，清理不会同时错过两边。
	for _, entry := range entries {
		if !strings.HasPrefix(entry.Name(), pendingMediaPrefix) || !entry.Type().IsRegular() {
			continue
		}
		checkpoint, err := s.pendingMediaCheckpoint(entry.Name())
		if err != nil {
			return nil, err
		}
		if checkpoint != nil {
			collect("", checkpoint)
		}
	}
	staged, err := s.repo.StagedMediaOutputs()
	if err != nil {
		return nil, err
	}
	for _, name := range staged {
		names[name] = true
	}
	return names, s.visitPendingMediaCheckpoints("", collect)
}
