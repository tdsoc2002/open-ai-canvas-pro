package app

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

var errProtocolVideoArchiveQueued = errors.New("作品已生成，等待归档")
var errInvalidArchivedVideo = errors.New("上游视频文件不完整或无法读取视频轨")

const protocolVideoArchivePrefix = "result-video-"

func protocolVideoArchiveName(taskID, upstreamID string) string {
	return protocolVideoArchivePrefix + *mediaUploadKey(taskID+":"+upstreamID, 0)
}

func (s *Service) queueProtocolVideoArchive(ctx context.Context, task *model.Task, config providerConfig, taskID string, spec protocol.RequestSpec, result *protocol.Result, ranged bool) (map[string]interface{}, error) {
	if taskID == "" {
		return nil, errors.New("视频归档需要上游任务 ID")
	}
	name := protocolVideoArchiveName(task.ID, taskID)
	checkpoint := &mediaCheckpoint{
		Mode: "video", Items: []mediaCheckpointItem{{TempName: name}}, StartedAt: time.Now(),
		VideoResultRequest: &spec, VideoResultTaskID: taskID, StandardVideo: !ranged,
	}
	if task.Status == model.TaskStatusRunning {
		checkpoint.WaitingSince = checkpoint.StartedAt
	}
	if result != nil {
		checkpoint.VideoUsage = result.Usage
	}
	if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
		return nil, &mediaRecoveryError{stage: "checkpoint", cause: err}
	}
	if task.Status == model.TaskStatusRunning {
		return nil, &mediaRecoveryError{stage: "download", cause: errProtocolVideoArchiveQueued}
	}
	return s.materializeTaskMedia(ctx, task, config, checkpoint)
}

func (s *Service) fetchVideoContent(ctx context.Context, task *model.Task, config providerConfig, cp *mediaCheckpoint, replacementBytes int64) ([]byte, error) {
	if cp.StandardVideo {
		data, _, err := s.downloadProtocolVideoResult(ctx, task, config, cp, replacementBytes)
		return data, err
	}
	return s.fetchProtocolVideoArchive(ctx, task.UserID, config, *cp.VideoResultRequest, s.mediaTempPath(cp.Items[0].TempName), replacementBytes)
}

func (s *Service) prepareProtocolVideoArchive(ctx context.Context, task *model.Task, config providerConfig, checkpoint *mediaCheckpoint) error {
	item := &checkpoint.Items[0]
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, 0))
	if err != nil {
		return err
	}
	if resource != nil && resource.Status == model.ResourceStatusReady {
		if err := s.verifyTaskMediaResource(task.UserID, resource); !errors.Is(err, errMediaObjectMissing) {
			if err != nil && checkpoint.StandardVideo && item.TempName != "" && item.SHA256 != "" {
				return nil
			}
			return err
		}
	}
	if item.TempName == "" {
		item.TempName = protocolVideoArchiveName(task.ID, checkpoint.VideoResultTaskID)
		if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
			return err
		}
	}
	path := s.mediaTempPath(item.TempName)
	if path == "" {
		return errors.New("视频归档暂存路径无效")
	}
	if _, err := os.Stat(path); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	config, err = s.resolveProviderConfig(config, task)
	if err != nil {
		return err
	}
	spec := *checkpoint.VideoResultRequest
	var replacementBytes int64
	if resource != nil && resource.Status == model.ResourceStatusReady {
		replacementBytes = resource.Size
	}
	data, err := s.fetchVideoContent(ctx, task, config, checkpoint, replacementBytes)
	if err != nil {
		return err
	}
	if len(data) == 0 {
		if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
			return errProtocolResultNotReady
		} else {
			return err
		}
	}
	adapter, ok := config.registry.Resolve(config.InterfaceType)
	if !ok {
		return errors.New("找不到原任务的结果清单协议")
	}
	raw, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return err
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return err
	}
	input.Config = config
	manifest, err := parseProtocolResultManifest(ctx, config, adapter, protocolRequestFromInput(input), checkpoint.VideoResultTaskID, "video", spec, data)
	if err != nil {
		return err
	}
	checkpoint.SourceTaskID = checkpoint.VideoResultTaskID
	checkpoint.Manifest = checkpoint.VideoResultRequest
	checkpoint.VideoResultRequest = nil
	if len(manifest.Usage) > 0 {
		checkpoint.VideoUsage = manifest.Usage
	}
	return s.stageProtocolMediaReferences(ctx, task, checkpoint, manifest.Videos)
}

type protocolVideoResume struct {
	ETag   string `json:"etag"`
	Size   int64  `json:"size"`
	Source string `json:"source"`
}

func (s *Service) fetchProtocolVideoArchive(ctx context.Context, userID string, config providerConfig, spec protocol.RequestSpec, path string, replacementBytes int64) ([]byte, error) {
	if _, err := s.prepareMediaStaging(); err != nil {
		return nil, err
	}
	downloadCtx, stall, stop := taskMediaDownloadContext(ctx)
	defer stop()
	req, err := newProtocolHTTPRequest(downloadCtx, config, spec)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept-Encoding", "identity")
	req.Header.Del("Range")
	req.Header.Del("If-Range")
	part, state := path+".part", path+".resume"
	var resume protocolVideoResume
	var offset int64
	if req.Method == http.MethodGet && req.Body == nil {
		if saved, err := os.ReadFile(state); err == nil && json.Unmarshal(saved, &resume) == nil && resume.ETag != "" && resume.Source != "" {
			if info, err := os.Stat(part); err == nil && info.Size() > 0 && info.Size() <= resume.Size {
				offset = info.Size()
				if offset < resume.Size {
					req.Header.Set("Range", fmt.Sprintf("bytes=%d-", offset))
					req.Header.Set("If-Range", resume.ETag)
				} else {
					return nil, promoteProtocolVideoPart(ctx, part, state, path)
				}
			}
		}
	}
	probe := offset == 0 && req.Method == http.MethodGet && req.Body == nil
	if probe {
		req.Header.Set("Range", "bytes=0-0")
	}
	var parallel protocolVideoResume
	var needsFullRequest bool
	receive := func(request *http.Request, probing bool) ([]byte, error) {
		data, _, err := doProviderResponse(request, func(string, []byte) { stall.Reset(mediaDownloadStallTimeout) }, func(response *http.Response) (bool, error) {
			if protocolResultIsJSON(response.Header.Get("Content-Type")) && response.StatusCode == http.StatusOK {
				return false, nil
			}
			var staged int64
			if response.StatusCode == http.StatusPartialContent {
				staged = offset
			}
			maxBytes, err := s.mediaDownloadLimit(userID, replacementBytes, staged)
			if err != nil {
				return true, err
			}
			if probing && response.StatusCode == http.StatusPartialContent {
				parallel, err = probeProtocolVideoRange(response, maxBytes)
				needsFullRequest = parallel.Size == 0
				return true, err
			}
			err = writeProtocolVideoResponse(downloadCtx, response, stall, path, part, state, maxBytes, offset, resume)
			return true, err
		})
		return data, mediaDownloadError(downloadCtx, err)
	}
	data, err := receive(req, probe)
	var httpErr providerHTTPError
	if offset > 0 && errors.As(err, &httpErr) && httpErr.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		if removeErr := removeProtocolVideoPartial(part, state); removeErr != nil {
			return nil, removeErr
		}
		return nil, fmt.Errorf("上游不接受原下载范围：%w", io.ErrUnexpectedEOF)
	}
	if probe && errors.As(err, &httpErr) && (httpErr.StatusCode == http.StatusBadRequest || httpErr.StatusCode == http.StatusRequestedRangeNotSatisfiable) {
		needsFullRequest = true
	} else if err != nil {
		return nil, err
	}
	if parallel.Size > 0 {
		stall.Stop()
		parallelErr := fetchProtocolVideoRanges(downloadCtx, req, path, state, parallel)
		if parallelErr == nil {
			return nil, nil
		}
		if _, err := os.Stat(path); err == nil {
			return nil, parallelErr
		}
		if err := downloadCtx.Err(); err != nil {
			return nil, err
		}
		needsFullRequest = true
	}
	if needsFullRequest {
		stall.Reset(mediaDownloadStallTimeout)
		fullRequest := req.Clone(downloadCtx)
		fullRequest.Header.Del("Range")
		return receive(fullRequest, false)
	}
	return data, err
}

func writeProtocolVideoResponse(ctx context.Context, response *http.Response, stall *time.Timer, path, part, state string, maxBytes, offset int64, resume protocolVideoResume) error {
	flags := os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	total := response.ContentLength
	// Persist an identity for the resolved object without saving signed URLs.
	source := protocolVideoResponseSource(response)
	if !protocolVideoRangeEncodingOK(response) {
		return errors.New("视频结果使用了不支持的内容编码")
	}
	switch response.StatusCode {
	case http.StatusOK:
		offset = 0
		resume = protocolVideoResume{ETag: response.Header.Get("ETag"), Size: total, Source: source}
	case http.StatusPartialContent:
		expected := fmt.Sprintf("bytes %d-%d/%d", offset, resume.Size-1, resume.Size)
		if offset <= 0 || source != resume.Source || response.Header.Get("ETag") != resume.ETag ||
			response.Header.Get("Content-Range") != expected || (total >= 0 && total != resume.Size-offset) {
			if err := removeProtocolVideoPartial(part, state); err != nil {
				return err
			}
			return fmt.Errorf("视频续传响应与原成片不一致：%w", io.ErrUnexpectedEOF)
		}
		flags = os.O_WRONLY | os.O_APPEND
		total = resume.Size
	default:
		return fmt.Errorf("视频结果端点返回意外的状态 %d", response.StatusCode)
	}
	if maxBytes <= offset || total > maxBytes {
		return StorageCapacityExceeded("视频结果超过账号剩余文件容量或暂存空间")
	}
	file, err := os.OpenFile(part, flags, 0600)
	if err != nil {
		return err
	}
	defer file.Close()
	if offset == 0 {
		// 只有明确的完整长度和强 ETag 才允许在下一次请求中拼接文件。
		if isStrongVideoETag(resume.ETag) && total > 0 {
			data, err := json.Marshal(resume)
			if err != nil {
				return err
			}
			if err := os.WriteFile(state, data, 0600); err != nil {
				return err
			}
			if err := syncProtocolVideoFile(state); err != nil {
				return err
			}
		} else if err := os.Remove(state); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	reader := mediaDownloadProgress{reader: trackMediaRead(ctx, response.Body), stall: stall}
	limit := maxBytes
	if total >= 0 {
		limit = total
	}
	n, err := io.Copy(file, io.LimitReader(reader, limit-offset+1))
	if err != nil {
		return err
	}
	if offset+n > limit {
		if err := file.Close(); err != nil {
			return err
		}
		if err := removeProtocolVideoPartial(part, state); err != nil {
			return err
		}
		return StorageCapacityExceeded("视频结果超出声明长度或暂存容量")
	}
	if total >= 0 && offset+n != total {
		return io.ErrUnexpectedEOF
	}
	if offset+n == 0 {
		return errInvalidArchivedVideo
	}
	if err := file.Close(); err != nil {
		return err
	}
	return promoteProtocolVideoPart(context.WithoutCancel(ctx), part, state, path)
}

func protocolVideoResponseSource(response *http.Response) string {
	url := response.Request.URL
	sum := sha256.Sum256([]byte(url.Scheme + "://" + url.Host + url.EscapedPath()))
	return hex.EncodeToString(sum[:])
}

func isStrongVideoETag(etag string) bool {
	return len(etag) >= 2 && etag[0] == '"' && etag[len(etag)-1] == '"' && !strings.ContainsRune(etag[1:len(etag)-1], '"')
}

func promoteProtocolVideoPart(ctx context.Context, part, state, path string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := syncProtocolVideoFile(part); err != nil {
		return err
	}
	if err := os.Rename(part, path); err != nil {
		return err
	}
	if err := syncProtocolVideoDirectory(filepath.Dir(path)); err != nil {
		return err
	}
	if err := os.Remove(state); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func syncProtocolVideoFile(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

func syncProtocolVideoDirectory(path string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func removeProtocolVideoPartial(part, state string) error {
	for _, path := range []string{state, part} {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func inspectProtocolVideoArchive(ctx context.Context, path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	var header [512]byte
	n, err := file.ReadAt(header[:], 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	mimeType := http.DetectContentType(header[:n])
	if n >= 12 && string(header[4:8]) == "ftyp" && string(header[8:12]) == "qt  " {
		mimeType = "video/quicktime"
	}
	switch mimeType {
	case "video/mp4", "video/quicktime":
		if err := validateArchiveMP4Boxes(ctx, file, info.Size()); err != nil {
			return "", err
		}
	case "video/webm":
	default:
		return "", errInvalidArchivedVideo
	}
	// Walk the stored packets without decoding or transcoding the video.
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		return "", errors.New("视频完整性校验需要 ffmpeg")
	}
	err = runVideoWithProgress(ctx, ffmpeg, "-xerror", "-protocol_whitelist", "file", "-i", path, "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-f", "null", "-")
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return "", fmt.Errorf("%w：视频数据包校验失败", errInvalidArchivedVideo)
		}
		return "", err
	}
	return mimeType, nil
}

// FFmpeg 即使卡住也可能定期输出同一个 frame，只有帧号增加才续期。
func runVideoWithProgress(ctx context.Context, bin string, args ...string) error {
	verifyCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	base := []string{"-nostdin", "-v", "error", "-nostats", "-progress", "pipe:1"}
	cmd := hideCommandWindow(exec.CommandContext(verifyCtx, bin, append(base, args...)...))
	progress, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	stall := time.AfterFunc(mediaDownloadStallTimeout, func() { cancel(fmt.Errorf("视频处理长时间无进展：%w", context.DeadlineExceeded)) })
	defer stall.Stop()
	scanner := bufio.NewScanner(progress)
	var frames int64
	for scanner.Scan() {
		if value, ok := strings.CutPrefix(scanner.Text(), "frame="); ok {
			if count, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64); err == nil && count > frames {
				frames = count
				markMediaProgress(ctx)
				stall.Reset(mediaDownloadStallTimeout)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		cancel(err)
	}
	err = cmd.Wait()
	if verifyCtx.Err() != nil {
		return context.Cause(verifyCtx)
	}
	return err
}

func validateArchiveMP4Boxes(ctx context.Context, file io.ReaderAt, size int64) error {
	var movie, media bool
	for offset := int64(0); offset < size; {
		if err := ctx.Err(); err != nil {
			return err
		}
		var header [16]byte
		if _, err := file.ReadAt(header[:8], offset); err != nil {
			return errInvalidArchivedVideo
		}
		length, headerSize := uint64(binary.BigEndian.Uint32(header[:4])), uint64(8)
		switch length {
		case 0:
			length = uint64(size - offset)
		case 1:
			if _, err := file.ReadAt(header[8:], offset+8); err != nil {
				return errInvalidArchivedVideo
			}
			length, headerSize = binary.BigEndian.Uint64(header[8:]), 16
		}
		if length < headerSize || length > uint64(size-offset) {
			return errInvalidArchivedVideo
		}
		kind := string(header[4:8])
		movie = movie || kind == "moov" && length > headerSize
		media = media || kind == "mdat" && length > headerSize
		offset += int64(length)
	}
	if !movie || !media {
		return errInvalidArchivedVideo
	}
	return nil
}
