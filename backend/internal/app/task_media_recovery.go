package app

import (
	"cmp"
	"context"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"io"
	"math"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"gorm.io/gorm"

	"yingce/backend/internal/imagebilling"
	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/storage"
)

// Recovery is keyed by the task, not a second generation or billing order.
type mediaCheckpoint struct {
	SourceConfig         *providerConfig       `json:"sourceConfig,omitempty"`
	OriginalImageRequest *protocol.RequestSpec `json:"originalImageRequest,omitempty"`
	LegacyPoll           string                `json:"legacyPoll,omitempty"`
	ImageRequest         *protocol.RequestSpec `json:"imageRequest,omitempty"`
	SourceTaskID         string                `json:"sourceTaskId,omitempty"`
	Manifest             *protocol.RequestSpec `json:"manifest,omitempty"`
	StandardVideo        bool                  `json:"standardVideo,omitempty"`
	ImageReceipt         *imageReceipt         `json:"imageReceipt,omitempty"`
	Mode                 string                `json:"mode"`
	Items                []mediaCheckpointItem `json:"items"`
	StartedAt            time.Time             `json:"startedAt"`
	WaitingSince         time.Time             `json:"waitingSince,omitzero"`
	Attempts             int                   `json:"attempts"`
	RetryStage           string                `json:"retryStage,omitempty"`
	RetrySince           time.Time             `json:"retrySince,omitzero"`
	ManualOnly           bool                  `json:"manualOnly,omitempty"`
	ManualAttempts       int                   `json:"manualAttempts"`
	LastManualAt         time.Time             `json:"lastManualAt"`
	VideoResultRequest   *protocol.RequestSpec `json:"videoResultRequest,omitempty"`
	VideoResultTaskID    string                `json:"videoResultTaskId,omitempty"`
	VideoUsage           map[string]any        `json:"videoUsage,omitempty"`
	// RefundedBilling 是管理员恢复已退款订单时的计费决定：charge 补扣，waive 免除。
	// 为空时，已退款订单交付成功后也不会自动补扣。
	RefundedOrderID string `json:"refundedOrderId,omitempty"`
	RefundedBilling string `json:"refundedBilling,omitempty"`
}

const (
	refundedBillingCharge = "charge"
	refundedBillingWaive  = "waive"
)

type mediaCheckpointItem struct {
	Bytes         int64                   `json:"bytes,omitempty"`
	SHA256        string                  `json:"sha256,omitempty"`
	Reference     protocol.MediaReference `json:"reference"`
	TempName      string                  `json:"tempName,omitempty"`
	MIMEType      string                  `json:"mimeType,omitempty"`
	ResourceID    string                  `json:"resourceId,omitempty"`
	VideoPreview  *taskVideoPreview       `json:"videoPreview,omitempty"`
	Waveform      []float64               `json:"waveform,omitempty"`
	FailureStage  string                  `json:"failureStage,omitempty"`
	DownloadSince time.Time               `json:"downloadSince,omitzero"`
	Failures      int                     `json:"failures,omitempty"`
	InvalidSource bool                    `json:"invalidSource,omitempty"`
}

type mediaRecoveryError struct {
	stage     string
	retryable bool
	cause     error
}
type mediaExecutionTaskKey struct{}

func (e *mediaRecoveryError) Error() string {
	return "作品已生成，但保存未完成：" + mediaFailureReason(e.stage, e.cause)
}
func (e *mediaRecoveryError) Unwrap() error { return e.cause }

var mediaRecoveryDelays = []time.Duration{15 * time.Second, time.Minute, 3 * time.Minute, 10 * time.Minute}

// 分类型记录在途数量，热调低上限时让已开始的保存自然结束。
type mediaSaveSlots struct {
	mu                  sync.Mutex
	image, video, audio int
	videoByChannel      map[string]int
}

func (slots *mediaSaveSlots) tryAcquire(mode, channelID string, policy RuntimeTaskPolicy) (func(), error) {
	slots.mu.Lock()
	defer slots.mu.Unlock()
	var active *int
	var limit int
	switch mode {
	case "image":
		active, limit = &slots.image, policy.ImageSaveConcurrency
	case "video":
		active, limit = &slots.video, policy.VideoSaveConcurrency
		channelActive := slots.videoByChannel[channelID]
		if channelActive >= min(limit, policy.VideoSaveChannelConcurrency) {
			return nil, errMediaRecoveryBusy
		}
		// 与源点动力一致，低占用渠道可以使用预留名额。
		if limit >= 12 && channelActive >= 4 {
			limit -= min(6, limit/6)
		}
	case "audio":
		active, limit = &slots.audio, policy.AudioSaveConcurrency
	default:
		return nil, errors.New("不支持的作品保存类型")
	}
	if *active >= limit {
		return nil, errMediaRecoveryBusy
	}
	*active++
	if mode == "video" {
		if slots.videoByChannel == nil {
			slots.videoByChannel = make(map[string]int)
		}
		slots.videoByChannel[channelID]++
	}
	return sync.OnceFunc(func() {
		slots.mu.Lock()
		defer slots.mu.Unlock()
		*active--
		if mode == "video" {
			slots.videoByChannel[channelID]--
			if slots.videoByChannel[channelID] == 0 {
				delete(slots.videoByChannel, channelID)
			}
		}
	}), nil
}

func mediaCheckpointItemLimit(mode string) int {
	if mode == "image" {
		return 128
	}
	return 32
}

func mediaFailureReason(stage string, cause error) string {
	if errors.Is(cause, errFallbackDiskSpace) {
		if stage == "upload" {
			return "云存储上传失败，" + errFallbackDiskSpace.Error()
		}
		return "云存储回读失败，" + errFallbackDiskSpace.Error()
	}
	var appErr *AppError
	if errors.As(cause, &appErr) {
		switch appErr.Reason {
		case ReasonStorageCapacity, ReasonQuotaExceeded, ReasonStorageReadOnly, "audio_duration_unverified":
			return appErr.Message
		case ReasonInvalidArgument:
			if stage == "upload" || stage == "local_save" {
				return appErr.Message
			}
		}
	}
	var upload *storage.COSUploadError
	switch {
	case errors.Is(cause, syscall.ENOSPC):
		return "服务器暂存空间不足"
	case errors.Is(cause, errInvalidArchivedImage), errors.Is(cause, errInvalidArchivedVideo):
		return "文件内容校验失败，文件可能已损坏"
	case errors.Is(cause, errMediaObjectMissing):
		return "原件缺失或内容校验不一致"
	case errors.Is(cause, errMediaDownloadStalled):
		return "下载超时，长时间未收到数据"
	case errors.As(cause, &upload):
		return upload.Error()
	case errors.Is(cause, io.ErrUnexpectedEOF):
		return "文件传输不完整"
	case errors.Is(cause, errStorageCircuitOpen):
		return "云存储暂时不可用"
	}
	switch classifyStorageError(cause).Code {
	case "Timeout", "RequestTimeout":
		if stage == "download" {
			return "下载超时"
		}
		return "保存文件超时"
	case "NetworkError":
		return "文件传输时网络连接异常"
	}
	return mediaStageLabel(stage)
}

func mediaStageLabel(stage string) string {
	switch stage {
	case "billing":
		return "原件已保存，图片用量待核对"
	case "download":
		return "下载结果失败"
	case "upload":
		return "上传至云存储失败"
	case "local_save":
		return "保存本地文件失败"
	case "register":
		return "登记作品失败"
	case "local_fallback":
		return "本地兜底保存失败"
	case "offload":
		return "同步对象存储失败"
	default:
		return "记录恢复信息失败"
	}
}

func (s *Service) decodeMediaCheckpoint(task *model.Task) (*mediaCheckpoint, error) {
	plain, err := s.decryptSettingSecret(task.MediaRecoveryJSON)
	if err != nil {
		return nil, err
	}
	var checkpoint mediaCheckpoint
	if err := json.Unmarshal([]byte(plain), &checkpoint); err != nil {
		return nil, err
	}
	if len(checkpoint.Items) == 0 || len(checkpoint.Items) > mediaCheckpointItemLimit(checkpoint.Mode) || (checkpoint.Mode != "image" && checkpoint.Mode != "video" && checkpoint.Mode != "audio") {
		return nil, errors.New("作品恢复信息无效")
	}
	return &checkpoint, nil
}

func (s *Service) writeMediaCheckpoint(task *model.Task, checkpoint *mediaCheckpoint, stage string, registered ...int) error {
	if isCanvasMediaResult(*task) && checkpoint.SourceConfig == nil {
		// 任务完成时会清理输入。只保留重新定位原渠道所需的字段，不延长用户密钥生命周期。
		var input canvasGenerationInput
		if json.Unmarshal([]byte(task.InputJSON), &input) == nil {
			c := input.Config
			checkpoint.SourceConfig = &providerConfig{ChannelID: c.ChannelID, ChannelModelKey: c.ChannelModelKey, Model: c.Model, APIFormat: c.APIFormat, InterfaceType: c.InterfaceType, BaseURL: c.BaseURL}
		}
	}
	data, err := json.Marshal(checkpoint)
	if err != nil {
		return err
	}
	encoded, err := s.encryptSettingSecret(string(data))
	if err != nil {
		return err
	}
	source := firstNonEmpty(checkpoint.VideoResultTaskID, checkpoint.SourceTaskID)
	if len(registered) == 0 {
		return s.repo.SaveTaskMediaCheckpoint(task, encoded, stage, source)
	}
	index := registered[0]
	id := checkpoint.Items[index].ResourceID
	if !isCanvasMediaResult(*task) {
		return s.repo.SaveTaskMediaCheckpoint(task, encoded, stage, source, id)
	}
	next := *task
	err = s.repo.Transaction(func(tx *repository.Repository) error {
		if err := tx.SaveTaskMediaCheckpoint(&next, encoded, stage, source, id); err != nil {
			return err
		}
		return tx.SaveMediaOutputs([]model.TaskMediaOutput{mediaOutputRow(&next, checkpoint, index)})
	})
	if err == nil {
		*task = next
	}
	return err
}

func (s *Service) saveMediaCheckpoint(task *model.Task, checkpoint *mediaCheckpoint, stage string, registered ...int) error {
	err := s.writeMediaCheckpoint(task, checkpoint, stage, registered...)
	if err != nil && task.MediaRecoveryJSON == "" && task.Status == model.TaskStatusRunning && !errors.Is(err, repository.ErrTaskStateConflict) {
		// 第一次入库中断时，保留与本次执行严格绑定的加密记录，供同一任务续存。
		if stashErr := s.stashPendingMediaCheckpoint(task, checkpoint); stashErr != nil {
			return errors.Join(err, stashErr)
		}
		return errors.Join(errMediaCheckpointPending, err)
	}
	return err
}

// 手写渠道返回内联文件或下载地址；声明式协议已经完成归档，其输出带 resourceId。
func archiveDirectCanvasMedia(ctx context.Context, task model.Task, input canvasGenerationInput, result map[string]any) (map[string]any, error) {
	if !isCanvasMediaResult(task) || task.Status != model.TaskStatusRunning {
		return result, nil
	}
	var refs []protocol.MediaReference
	add := func(raw string) {
		ref := protocol.MediaReference{Kind: input.Mode}
		if strings.HasPrefix(raw, "data:") {
			ref.DataURL = raw
		} else {
			ref.URL = raw
		}
		refs = append(refs, ref)
	}
	if input.Mode == "image" {
		switch images := result["images"].(type) {
		case []map[string]string:
			for _, image := range images {
				add(image["dataUrl"])
				if fallback := image["url"]; fallback != "" {
					refs[len(refs)-1].URL = fallback
				}
			}
		case []string:
			for _, image := range images {
				add(image)
			}
		}
	} else if media, ok := result[input.Mode].(map[string]any); ok && media["resourceId"] == nil {
		if raw, ok := media["dataUrl"].(string); ok {
			add(raw)
		}
	}
	if len(refs) == 0 {
		return result, nil
	}
	cp := &mediaCheckpoint{Mode: input.Mode, ImageReceipt: directImageReceipt(ctx, input)}
	if archived, handled, err := recoverProtocolOutputs(ctx, input.Config, refs, cp); handled {
		return archived, err
	}
	return nil, &mediaRecoveryError{stage: "checkpoint", cause: errors.New("生成任务缺少归档上下文")}
}

func directImageReceipt(ctx context.Context, input canvasGenerationInput) *imageReceipt {
	metadata, _ := ctx.Value(providerAnalyticsKey{}).(providerAnalyticsContext)
	if input.Mode != "image" || metadata.BillingMode != imagebilling.Mode {
		return nil
	}
	return &imageReceipt{Inputs: len(protocolRequestFromInput(input).Images)}
}

func recoverProtocolMedia(ctx context.Context, config providerConfig, mode string, references []protocol.MediaReference) (map[string]interface{}, bool, error) {
	return recoverProtocolOutputs(ctx, config, references, &mediaCheckpoint{Mode: mode})
}

func recoverProtocolOutputs(ctx context.Context, config providerConfig, references []protocol.MediaReference, checkpoint *mediaCheckpoint) (map[string]interface{}, bool, error) {
	metadata, ok := ctx.Value(providerAnalyticsKey{}).(providerAnalyticsContext)
	if !ok || metadata.Service == nil || metadata.TaskID == "" {
		return nil, false, nil
	}
	s := metadata.Service
	executing, ok := ctx.Value(mediaExecutionTaskKey{}).(model.Task)
	if !ok {
		return nil, false, nil
	}
	task := &executing
	manualMPSRecovery := task.Status == model.TaskStatusFailed && strings.HasPrefix(task.LeaseOwner, "manual-recovery:") &&
		checkpoint.Mode == "video" && isCanvasMediaResult(*task) && isTencentMPSVideoProtocol(config.InterfaceType)
	if task.Status != model.TaskStatusRunning && !manualMPSRecovery {
		return nil, false, nil
	}
	if task.MediaRecoveryJSON != "" {
		result, err := s.resumeTaskMedia(ctx, task)
		return result, true, err
	}
	checkpoint.StartedAt = time.Now()
	if checkpoint.Mode != "video" {
		checkpoint.VideoUsage = nil
	}
	if err := s.stageProtocolMediaReferences(ctx, task, checkpoint, references); err != nil {
		return nil, true, &mediaRecoveryError{stage: "checkpoint", cause: err}
	}
	result, err := s.materializeTaskMedia(ctx, task, config, checkpoint)
	return result, true, err
}

func (s *Service) stageProtocolMediaReferences(ctx context.Context, task *model.Task, checkpoint *mediaCheckpoint, references []protocol.MediaReference) error {
	if len(references) == 0 || len(references) > mediaCheckpointItemLimit(checkpoint.Mode) {
		return errors.New("生成结果数量超过恢复限制")
	}
	if receipt := checkpoint.ImageReceipt; receipt != nil && receipt.Expected > len(references) && receipt.Expected <= mediaCheckpointItemLimit(checkpoint.Mode) {
		references = append(references, make([]protocol.MediaReference, receipt.Expected-len(references))...)
	}
	previous := checkpoint.Items
	checkpoint.Items = make([]mediaCheckpointItem, len(references))
	if len(previous) == 1 && len(references) == 1 && checkpoint.OriginalImageRequest != nil {
		checkpoint.Items[0].Failures = previous[0].Failures
		checkpoint.Items[0].DownloadSince = previous[0].DownloadSince
	}
	hasInline := false
	for index, reference := range references {
		if reference.DataURL == "" && strings.HasPrefix(reference.URL, "data:") {
			reference.DataURL, reference.URL = reference.URL, ""
		}
		item := &checkpoint.Items[index]
		item.Reference = protocol.MediaReference{ID: reference.ID, MIMEType: reference.MIMEType, Name: reference.Name, Order: reference.Order, ExplicitZeroOrder: reference.ExplicitZeroOrder, Metadata: reference.Metadata}
		if len(reference.URL) <= 16_384 {
			item.Reference.URL = reference.URL
		} else {
			item.InvalidSource = reference.DataURL == ""
		}
		if reference.DataURL != "" {
			header, _, _ := strings.Cut(reference.DataURL, ",")
			item.MIMEType = strings.TrimSuffix(strings.TrimPrefix(header, "data:"), ";base64")
			if staged, ok := takeProviderMedia(ctx, reference.DataURL); ok {
				item.TempName = staged.name
				// 裸 PCM 没有容器签名。其余格式在读取暂存文件时按内容识别。
				if checkpoint.Mode != "audio" || !strings.EqualFold(item.MIMEType, "audio/pcm") {
					item.MIMEType = ""
				}
				item.Reference.MIMEType = item.MIMEType
				continue
			}
			if len(item.MIMEType) > 128 || !strings.HasPrefix(item.MIMEType, checkpoint.Mode+"/") {
				item.MIMEType, item.InvalidSource = "", item.Reference.URL == ""
				continue
			}
			item.TempName = "result-" + newID()
			item.Reference.DataURL = reference.DataURL
			hasInline = true
		}
	}
	if !hasInline {
		return s.saveMediaCheckpoint(task, checkpoint, "download")
	}
	// 先原子发布含原始字节的完整记录。中途重启可重做解码，数据库中不会出现只有文件名的空检查点。
	return s.commitInlineCheckpoint(task, checkpoint)
}

func (s *Service) commitInlineCheckpoint(task *model.Task, checkpoint *mediaCheckpoint) error {
	if err := s.stashPendingMediaCheckpoint(task, checkpoint); err != nil {
		for i := range checkpoint.Items {
			checkpoint.Items[i].Reference.DataURL = ""
		}
		return err
	}
	if err := s.commitPendingMedia(task, checkpoint); err != nil {
		return errors.Join(errMediaCheckpointPending, err)
	}
	s.removePendingMedia(task)
	return nil
}

func (s *Service) resumeTaskMedia(ctx context.Context, task *model.Task) (map[string]interface{}, error) {
	checkpoint, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return nil, &mediaRecoveryError{stage: "checkpoint", cause: err}
	}
	raw, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return nil, &mediaRecoveryError{stage: "checkpoint", cause: err}
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return nil, &mediaRecoveryError{stage: "checkpoint", cause: err}
	}
	requestTask := *task
	requestTask.InputJSON = raw
	ctx, cleanup := s.withProviderMedia(ctx, task.UserID, checkpoint.Mode, 0)
	defer cleanup()
	return s.materializeTaskMedia(withProviderAnalytics(ctx, s, requestTask), task, input.Config, checkpoint)
}

func (s *Service) materializeTaskMedia(ctx context.Context, task *model.Task, config providerConfig, checkpoint *mediaCheckpoint) (result map[string]interface{}, err error) {
	defer func() {
		var failure *mediaRecoveryError
		if err != nil && !errors.As(err, &failure) {
			err = &mediaRecoveryError{stage: task.MediaStage, retryable: retryableMediaRegistration(err), cause: err}
		}
	}()
	policy, err := s.runtimeConcurrencySetting()
	if err != nil {
		return nil, &mediaRecoveryError{stage: "checkpoint", retryable: true, cause: err}
	}
	channelID := firstNonEmpty(config.ChannelID, systemChannelIDFromBaseURL(config.BaseURL))
	release, err := s.mediaSaves.tryAcquire(checkpoint.Mode, channelID, policy)
	if err != nil {
		return nil, &mediaRecoveryError{stage: task.MediaStage, cause: err}
	}
	defer release()
	if !checkpoint.WaitingSince.IsZero() {
		// 仅扣除等待保存名额的时间，实际下载、上传和退避仍计入恢复窗口。
		checkpoint.StartedAt = checkpoint.StartedAt.Add(time.Since(checkpoint.WaitingSince))
		checkpoint.WaitingSince = time.Time{}
		if err := s.saveMediaCheckpoint(task, checkpoint, task.MediaStage); err != nil {
			return nil, &mediaRecoveryError{stage: "checkpoint", retryable: true, cause: err}
		}
	}
	if _, err := s.mediaTaskProject(task); err != nil {
		return nil, &mediaRecoveryError{stage: "register", retryable: retryableMediaRegistration(err), cause: err}
	}
	if checkpoint.OriginalImageRequest != nil && len(checkpoint.Items) == 1 && checkpoint.Items[0].ResourceID == "" {
		if _, statErr := os.Stat(s.mediaTempPath(checkpoint.Items[0].TempName)); errors.Is(statErr, os.ErrNotExist) {
			checkpoint.ImageRequest = checkpoint.OriginalImageRequest
		}
	}
	if checkpoint.ImageRequest != nil {
		if err := s.prepareProtocolImageArchive(ctx, task, config, checkpoint); err != nil {
			return nil, &mediaRecoveryError{stage: "download", retryable: retryableOriginalDownload(err) || retryableMediaRegistration(err), cause: err}
		}
	}
	if checkpoint.VideoResultTaskID != "" && checkpoint.VideoResultRequest != nil {
		if err := s.prepareProtocolVideoArchive(ctx, task, config, checkpoint); err != nil {
			var failure *mediaRecoveryError
			if errors.As(err, &failure) {
				if failure.stage == "download" && retryableOriginalDownload(err) {
					failure.retryable = true
				}
				return nil, failure
			}
			return nil, &mediaRecoveryError{stage: "download", retryable: retryableOriginalDownload(err) || retryableMediaRegistration(err), cause: err}
		}
	}
	// 只调整抓取顺序，上传键、计费和结果仍按上游原始序号对应。
	order := make([]int, len(checkpoint.Items))
	deadlines := make([]int64, len(order))
	now := time.Now()
	for i, item := range checkpoint.Items {
		order[i], deadlines[i] = i, math.MaxInt64
		if len(order) > 1 && item.ResourceID == "" && item.TempName == "" {
			if expiry := mediaSourceExpiry(item.Reference.URL); expiry != nil && expiry.After(now) {
				deadlines[i] = expiry.Unix()
			}
		}
	}
	slices.SortStableFunc(order, func(i, j int) int { return cmp.Compare(deadlines[i], deadlines[j]) })
	items := make([]interface{}, len(checkpoint.Items))
	var failure *mediaRecoveryError
	for _, index := range order {
		if err := ctx.Err(); err != nil {
			return nil, &mediaRecoveryError{stage: task.MediaStage, retryable: true, cause: err}
		}
		item := &checkpoint.Items[index]
		if item.FailureStage != "" {
			if failure == nil {
				failure = &mediaRecoveryError{stage: item.FailureStage, cause: errors.New("单份作品保存失败，等待人工恢复")}
			}
			continue
		}
		output, err := s.materializeTaskMediaItem(ctx, task, config, checkpoint, index)
		if err != nil {
			var itemErr *mediaRecoveryError
			if errors.Is(err, repository.ErrTaskStateConflict) || errors.Is(err, errMediaCheckpointPending) || !errors.As(err, &itemErr) {
				return nil, err
			}
			item.Failures++
			if itemErr.stage == "download" && isCanvasMediaResult(*task) {
				if item.DownloadSince.IsZero() {
					item.DownloadSince = time.Now()
				}
				if time.Since(item.DownloadSince) >= 24*time.Hour {
					itemErr.retryable = false
				}
			}
			if !itemErr.retryable && len(items) > 1 && isCanvasMediaResult(*task) {
				item.FailureStage = itemErr.stage
			}
			// 单项失败不影响其余原件入库。保留重试机会，但不能把缺图的整单标记为成功。
			if failure == nil || itemErr.retryable {
				failure = itemErr
			}
			continue
		}
		// 同一请求的兄弟文件可永久失败，已成功的原件先独立入库，保留上游序号。
		if checkpoint.RefundedBilling == "" && (len(items) > 1 || checkpoint.ImageReceipt != nil && task.BillingOrderID != "") && isCanvasMediaResult(*task) {
			if err := s.repo.Transaction(func(tx *repository.Repository) error {
				if task.BillingOrderID != "" {
					order, err := tx.LockMediaOrder(task.BillingOrderID)
					if err != nil {
						return err
					}
					if !mediaOrderAllowsDelivery(*task, *order, nil) {
						return repository.ErrTaskStateConflict
					}
				}
				if err := tx.CheckMediaRegistrationLease(task); err != nil {
					return err
				}
				writer := Service{repo: tx, dataDir: s.dataDir}
				return writer.registerMediaItems(*task, checkpoint.Mode, checkpoint.Items, index)
			}); err != nil {
				if errors.Is(err, repository.ErrTaskStateConflict) {
					return nil, err
				}
				if failure == nil || retryableMediaRegistration(err) {
					failure = &mediaRecoveryError{stage: "register", retryable: retryableMediaRegistration(err), cause: err}
				}
				continue
			}
		}
		items[index] = output
	}
	if failure != nil {
		if isCanvasMediaResult(*task) {
			if err := s.saveMediaCheckpoint(task, checkpoint, failure.stage); err != nil {
				return nil, err
			}
		}
		return nil, failure
	}
	result = map[string]interface{}{"mode": checkpoint.Mode}
	if checkpoint.Mode == "image" {
		if receipt := checkpoint.ImageReceipt; receipt != nil {
			if err := s.recordArchivedImageUsage(ctx, task, checkpoint, items); err != nil {
				return nil, &mediaRecoveryError{stage: "billing", retryable: retryableMediaRegistration(err), cause: err}
			}
			if len(receipt.Usage) > 0 {
				result["usage"] = receipt.Usage
			}
		}
		result["images"] = items
	} else if checkpoint.Mode == "audio" {
		result["audios"] = items
		// Keep the legacy singular field for clients that render one audio result.
		result["audio"] = items[0]
	} else {
		result[checkpoint.Mode] = items[0]
		if len(items) > 1 {
			result["videos"] = items
		}
	}
	if len(checkpoint.VideoUsage) > 0 {
		result["usage"] = checkpoint.VideoUsage
	}
	return result, nil
}

func (s *Service) materializeTaskMediaItem(ctx context.Context, task *model.Task, config providerConfig, checkpoint *mediaCheckpoint, index int) (map[string]interface{}, error) {
	item := &checkpoint.Items[index]
	if item.InvalidSource {
		return nil, &mediaRecoveryError{stage: "download", cause: errors.New("上游媒体地址或内联内容无效")}
	}
	resource, err := s.resourceForUploadKey(task.UserID, mediaUploadKey(task.ID, index))
	if err != nil {
		return nil, &mediaRecoveryError{stage: "register", retryable: true, cause: err}
	}
	needsStorage := resource == nil || resource.Status != model.ResourceStatusReady
	if !needsStorage {
		if resource.Kind != checkpoint.Mode || (item.ResourceID != "" && item.ResourceID != resource.ID) {
			return nil, &mediaRecoveryError{stage: "register", cause: errors.New("恢复资源与本次作品不一致")}
		}
		var err error
		if item.TempName != "" && item.SHA256 != "" {
			err = s.verifyArchivedBytes(resource, item.SHA256)
		} else {
			err = s.verifyTaskMediaResource(task.UserID, resource)
		}
		if err != nil {
			err = s.rescueUnreadableUpload(task, checkpoint, index, resource, err)
		}
		if err != nil && !errors.Is(err, errMediaObjectMissing) {
			return nil, &mediaRecoveryError{stage: "register", retryable: true, cause: err}
		}
		needsStorage = err != nil
	}
	if needsStorage {
		path := s.mediaTempPath(item.TempName)
		info, statErr := os.Lstat(path)
		if path == "" || errors.Is(statErr, os.ErrNotExist) {
			if checkpoint.VideoResultTaskID != "" && checkpoint.VideoResultRequest != nil {
				return nil, &mediaRecoveryError{stage: "download", retryable: true, cause: errors.New("视频归档暂存文件不可读")}
			}
			if item.Reference.URL == "" && checkpoint.VideoResultRequest == nil && (checkpoint.SourceTaskID == "" && checkpoint.Manifest == nil || isTencentMPSProtocol(config.InterfaceType)) {
				return nil, &mediaRecoveryError{stage: "download", cause: errors.New("暂存原件不可用且上游没有可重新下载的地址")}
			}
			item.TempName = "result-" + newID()
			if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
				return nil, err
			}
			if config.registry == nil {
				config, err = s.resolveProviderConfig(config, task)
				if err != nil {
					return nil, &mediaRecoveryError{stage: "download", retryable: retryableMediaRegistration(err), cause: err}
				}
			}
			if checkpoint.VideoResultRequest != nil {
				data, _, err := s.downloadProtocolVideoResult(ctx, task, config, checkpoint, 0)
				if err != nil {
					return nil, &mediaRecoveryError{stage: "download", retryable: retryableMediaRecovery(err), cause: err}
				}
				if len(data) > 0 || item.MIMEType == "" {
					return nil, &mediaRecoveryError{stage: "download", cause: errors.New("上游结果端点未返回视频文件")}
				}
			} else {
				var replacementBytes int64
				if resource != nil && resource.Status == model.ResourceStatusReady {
					replacementBytes = resource.Size
				}
				temp, mimeType, err := s.downloadOriginalReference(ctx, task, config, checkpoint, index, true, replacementBytes)
				if err != nil {
					return nil, &mediaRecoveryError{stage: "download", retryable: retryableOriginalDownload(err) || retryableMediaRegistration(err), cause: err}
				}
				if temp != item.TempName {
					if err := s.publishMediaTemp(temp, item.TempName); err != nil {
						return nil, err
					}
				}
				item.MIMEType = mimeType
			}
			path = s.mediaTempPath(item.TempName)
		} else if statErr != nil {
			return nil, &mediaRecoveryError{stage: "local_save", retryable: true, cause: statErr}
		} else if !info.Mode().IsRegular() {
			return nil, &mediaRecoveryError{stage: "local_save", cause: errors.New("暂存作品不是普通文件")}
		} else if item.MIMEType == "" && checkpoint.VideoResultTaskID == "" {
			// 下载完成到下一次写检查点之间重启时，直接读取已发布的原件。
			item.MIMEType, err = stagedMediaMIMEType(path, checkpoint.Mode)
			if err != nil {
				return nil, &mediaRecoveryError{stage: "download", cause: err}
			}
		}
		if checkpoint.Mode == "video" {
			item.MIMEType, err = inspectProtocolVideoArchive(ctx, path)
			if err != nil {
				if errors.Is(err, errInvalidArchivedVideo) && (checkpoint.VideoResultRequest != nil || item.Reference.URL != "") {
					if removeErr := os.Remove(path); removeErr != nil && !os.IsNotExist(removeErr) {
						return nil, &mediaRecoveryError{stage: "download", cause: errors.Join(err, removeErr)}
					}
					return nil, &mediaRecoveryError{stage: "download", retryable: true, cause: err}
				}
				return nil, &mediaRecoveryError{stage: "download", retryable: retryableMediaRecovery(err), cause: err}
			}
		}
		if checkpoint.Mode == "video" && tencentVODKlingMuteOutput(config) {
			if err := muteTencentVODKlingVideo(ctx, path); err != nil {
				return nil, &mediaRecoveryError{stage: "download", retryable: true, cause: err}
			}
			item.MIMEType = "video/mp4"
		}
		digest, err := mediaFileDigest(path)
		if err != nil {
			return nil, &mediaRecoveryError{stage: "local_save", retryable: true, cause: err}
		}
		if item.SHA256 != "" && digest != item.SHA256 {
			return nil, &mediaRecoveryError{stage: "download", cause: errMediaObjectMissing}
		}
		item.SHA256 = digest
		stage := "local_save"
		_, _, oss, settingErr := s.activeResourceOSSSetting()
		if settingErr != nil {
			return nil, &mediaRecoveryError{stage: "upload", retryable: retryableMediaRegistration(settingErr), cause: settingErr}
		}
		if oss || (resource != nil && resource.Provider != "local") {
			stage = "upload"
		}
		if err := s.saveMediaCheckpoint(task, checkpoint, stage); err != nil {
			return nil, err
		}
		started := time.Now()
		var fallbackCause error
		options := taskMediaStorageOptions{
			allowLocalFallback:    checkpoint.VideoResultTaskID == "" || checkpoint.StandardVideo,
			requireDecodableAudio: config.InterfaceType == tack2aiAudioTaskProtocol,
		}
		resource, fallbackCause, err = s.storeTaskMediaFile(task, index, path, item.MIMEType, checkpoint.Mode, resource, options)
		// 仅已确认内容损坏时重取上游文件；FFmpeg 缺失或超时仍保留暂存原件。
		var decodeErr *AppError
		invalidAudio := options.requireDecodableAudio && errors.As(err, &decodeErr) && decodeErr.Reason == "audio_duration_unverified"
		if invalidAudio {
			stage = "download"
		}
		if fallbackCause != nil {
			// 直传失败已由本地兜底接住：分别记录失败的上传和成功的兜底保存。
			s.logMediaStage(*task, stage, started, fallbackCause)
			s.logMediaStage(*task, "local_fallback", started, nil)
		} else {
			s.logMediaStage(*task, stage, started, err)
		}
		if err != nil {
			if errors.Is(err, errInvalidArchivedImage) || invalidAudio {
				if checkpoint.OriginalImageRequest != nil && len(checkpoint.Items) == 1 {
					checkpoint.ImageRequest = checkpoint.OriginalImageRequest
				} else if item.Reference.URL == "" {
					item.InvalidSource = true
					return nil, &mediaRecoveryError{stage: "download", cause: err}
				}
				item.SHA256 = ""
				if err := s.saveMediaCheckpoint(task, checkpoint, "download"); err != nil {
					return nil, err
				}
				if removeErr := os.Remove(path); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
					return nil, removeErr
				}
				return nil, &mediaRecoveryError{stage: "download", retryable: true, cause: err}
			}
			return nil, &mediaRecoveryError{stage: stage, retryable: retryableMediaRecovery(err) || retryableMediaRegistration(err), cause: err}
		}
		if err := s.verifyArchivedBytes(resource, item.SHA256); err != nil {
			if rescueErr := s.rescueUnreadableUpload(task, checkpoint, index, resource, err); rescueErr != nil {
				return nil, &mediaRecoveryError{stage: "register", retryable: true, cause: rescueErr}
			}
		}
		s.prepareTaskMediaPreview(ctx, task, item, resource, path)
	}
	if item.ResourceID == resource.ID && item.TempName == "" && !needsStorage {
		return taskMediaResourceOutput(task.UserID, resource, *item), nil
	}
	previous := *item
	item.ResourceID, item.TempName, item.Bytes = resource.ID, "", resource.Size
	if err := s.saveMediaCheckpoint(task, checkpoint, "register", index); err != nil {
		*item = previous
		return nil, &mediaRecoveryError{stage: "register", retryable: true, cause: err}
	}
	if path := s.mediaTempPath(previous.TempName); path != "" {
		if removeErr := os.Remove(path); removeErr != nil && !os.IsNotExist(removeErr) {
			_ = s.log(task.UserID, task.ID, "warn", "清理作品暂存文件失败", "")
		}
	}
	return taskMediaResourceOutput(task.UserID, resource, *item), nil
}

func taskMediaResourceOutput(userID string, resource *model.Resource, item mediaCheckpointItem) map[string]interface{} {
	reference := item.Reference
	url := workspaceResourceFileURL(userID, resource.ID)
	output := map[string]interface{}{"dataUrl": url, "url": url, "resourceId": resource.ID, "storageKey": "resource:" + resource.ID, "mimeType": resource.MimeType, "bytes": resource.Size, "width": resource.Width, "height": resource.Height, "durationMs": resource.DurationMs}
	if item.VideoPreview != nil {
		output["videoPreview"] = item.VideoPreview
	}
	if len(item.Waveform) > 0 {
		output["waveform"], output["waveformVersion"] = item.Waveform, 2
	}
	if len(reference.Metadata) > 0 {
		output["metadata"] = reference.Metadata
	}
	if reference.Name != "" {
		output["name"] = reference.Name
	}
	return output
}

var errMediaRecoveryBusy = errors.New("作品保存并发已满")

// 仅用于已确认生成的结果读取。CDN 可能在回查时仍返回同一个地址。
func retryableOriginalDownload(err error) bool {
	return errors.Is(err, errProtocolResultNotReady) || retryableMediaRecovery(err) || staleMediaAddress(err)
}

func staleMediaAddress(err error) bool {
	var upstream providerHTTPError
	return errors.As(err, &upstream) && (upstream.StatusCode == 401 || upstream.StatusCode == 403 || upstream.StatusCode == 404 || upstream.StatusCode == 410)
}

func retryableMediaRecovery(err error) bool {
	// 作品暂停、租约轮换等会取消 worker context；上游已出图时必须重试下载，不能当成不可恢复失败。
	// 用户主动取消时任务状态已是 cancelled，handleMediaRecoveryFailure 会因状态冲突退出，不会误重试。
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || retryableProtocolMediaDownload(err) {
		return true
	}
	// 对象存储的 503 / 限流 / 超时由各家 SDK 的错误类型表达，不是 providerHTTPError。
	if classifyStorageError(err).Transient {
		return true
	}
	var upstream providerHTTPError
	return errors.As(err, &upstream) && (upstream.StatusCode == 429 || upstream.StatusCode == 408 || upstream.StatusCode >= 500)
}

// 可重取的上游文件有时效，已经取得的原件在存储、登记阶段不因自动重试次数耗尽而放弃。
func mediaRetryDelay(task *model.Task, cp *mediaCheckpoint, failure *mediaRecoveryError) (time.Duration, bool) {
	if !failure.retryable || cp.ManualOnly {
		return 0, false
	}
	if !isCanvasMediaResult(*task) {
		if cp.Attempts >= len(mediaRecoveryDelays) || time.Since(cp.StartedAt) >= 20*time.Minute {
			return 0, false
		}
	} else {
		if cp.RetryStage != failure.stage {
			cp.Attempts = 0
			cp.RetryStage, cp.RetrySince = failure.stage, time.Now()
		}
		if failure.stage == "download" && time.Since(cp.RetrySince) >= 24*time.Hour {
			for _, item := range cp.Items {
				if item.ResourceID == "" && item.FailureStage == "" && !item.DownloadSince.IsZero() && time.Since(item.DownloadSince) < 24*time.Hour {
					return 15 * time.Minute, true
				}
			}
			return 0, false
		}
	}
	if cp.Attempts < len(mediaRecoveryDelays) {
		return mediaRecoveryDelays[cp.Attempts], true
	}
	if failure.stage == "download" {
		return 15 * time.Minute, true
	}
	return min(time.Hour, 15*time.Minute<<min(2, cp.Attempts-len(mediaRecoveryDelays))), true
}

// Called before the generic execution failure path, so result delivery cannot be
// mistaken for model failure or trigger a second generation.
func (s *Service) handleMediaRecoveryFailure(task *model.Task, cause error) error {
	latest, err := s.repo.Task(task.ID)
	if err != nil {
		return err
	}
	if latest.Status != model.TaskStatusRunning || latest.LeaseOwner != task.LeaseOwner {
		return repository.ErrTaskStateConflict
	}
	task.MediaRecoveryJSON, task.MediaStage, task.ProviderRequestID = latest.MediaRecoveryJSON, latest.MediaStage, latest.ProviderRequestID
	if task.MediaRecoveryJSON == "" || errors.Is(cause, errMediaCheckpointPending) {
		if err := s.restorePendingMediaCheckpoint(task); err != nil {
			return err
		}
		if task.MediaRecoveryJSON != "" {
			return s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, "作品已生成，等待归档", 0)
		}
	}
	var failure *mediaRecoveryError
	if !errors.As(cause, &failure) {
		failure = &mediaRecoveryError{stage: task.MediaStage, retryable: true, cause: cause}
	}
	if task.MediaRecoveryJSON != "" {
		checkpoint, decodeErr := s.decodeMediaCheckpoint(task)
		if decodeErr != nil {
			return decodeErr
		}
		if errors.Is(cause, errMediaRecoveryBusy) {
			if checkpoint.WaitingSince.IsZero() {
				checkpoint.WaitingSince = time.Now()
				if err := s.saveMediaCheckpoint(task, checkpoint, task.MediaStage); err != nil {
					return err
				}
			}
			delay := 5 * time.Second
			if checkpoint.Mode == "video" {
				delay = 2 * time.Second
			}
			return s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, "作品已生成，等待保存", delay)
		}
		if delay, ok := mediaRetryDelay(task, checkpoint, failure); ok {
			delay += time.Duration(rand.IntN(5_000)) * time.Millisecond
			var upstream providerHTTPError
			if errors.As(cause, &upstream) {
				delay = max(delay, min(upstream.RetryAfter, 10*time.Minute))
			}
			checkpoint.Attempts++
			if checkpoint.Attempts == 5 {
				_ = s.log(task.UserID, task.ID, "warn", "作品归档持续失败", failure.stage)
			}
			if err := s.saveMediaCheckpoint(task, checkpoint, failure.stage); err != nil {
				return err
			}
			return s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, "作品已生成，保存遇到问题，正在自动恢复", delay)
		}
		if failure.stage == "download" {
			if delivered, partialErr := s.deliverPartialImages(task, checkpoint); delivered {
				return nil
			} else if partialErr != nil {
				if errors.Is(partialErr, repository.ErrTaskStateConflict) {
					return partialErr
				}
				if retryableMediaRegistration(partialErr) {
					return s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, "正在恢复部分作品交付", time.Minute)
				}
				failure = &mediaRecoveryError{stage: "billing", cause: partialErr}
			}
		}
		if err := s.saveMediaCheckpoint(task, checkpoint, failure.stage); err != nil {
			return err
		}
	}
	// Billing belongs to the original generation. A delivery failure cannot refund
	// or submit it again implicitly; the existing reconciliation path is retained.
	return s.terminalCoordinator().handleResultPersistenceFailureError(task, failure)
}

// 团队作品属于工作区，原订单的用户字段则是提交成员。
func (s *Service) mediaRecoveryOrder(task *model.Task) (*model.BillingOrder, error) {
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		return nil, err
	}
	if teamID, team := model.TeamIDFromContentKey(task.UserID); team {
		if err := s.authorizeTeamTaskOrder(task, teamID, order); err != nil {
			return nil, err
		}
	} else if order.TaskID != task.ID || order.TeamID != "" || order.UserID != task.UserID {
		return nil, BadAuthRequest("任务与计费订单归属不一致")
	}
	return order, nil
}

func (s *Service) RecoverTaskMedia(userID, id string) (*model.Task, error) {
	if s.IsDraining() {
		return nil, BadAuthRequest("服务正在维护，请稍后重试保存")
	}
	task, err := s.repo.TaskForUser(userID, strings.TrimSpace(id))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("任务不存在")
	}
	if err != nil {
		return nil, err
	}
	if task.MediaRecoveryJSON == "" {
		return nil, BadAuthRequest("该任务没有可恢复的作品，请先核对上游结果")
	}
	if task.Status == model.TaskStatusRunning || task.Status == model.TaskStatusQueued || task.Status == model.TaskStatusSucceeded {
		return taskForOutput(*task), nil
	}
	if task.MediaStage == "partial" {
		return nil, BadAuthRequest("已按交付张数结算，请从任务详情下载已保存的图片")
	}
	if task.Status != model.TaskStatusFailed {
		return nil, BadAuthRequest("仅保存失败的作品可以恢复")
	}
	if _, err := s.mediaTaskProject(task); err != nil {
		return nil, err
	}
	if err := s.taskBilling().CheckRetryEligibility(task.BillingOrderID); err != nil && !errors.Is(err, errTaskBillingReview) {
		return nil, err
	}
	// Never silently restore a refunded order (the old video recovery does that).
	if task.BillingOrderID != "" {
		order, err := s.mediaRecoveryOrder(task)
		if err != nil {
			return nil, err
		}
		if order.Status == model.BillingStatusRefunded {
			return nil, BadAuthRequest("原任务已退款，请联系管理员处理作品，不会自动重新扣费")
		}
	}
	checkpoint, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return nil, err
	}
	if checkpoint.ManualAttempts >= 3 {
		return nil, BadAuthRequest("已达到重试保存上限，请联系管理员核对渠道结果")
	}
	if time.Since(checkpoint.LastManualAt) < time.Minute {
		return nil, BadAuthRequest("请稍后再试，重试保存间隔至少一分钟")
	}
	checkpoint.ManualAttempts++
	checkpoint.LastManualAt = time.Now()
	// Manual recovery is one attempt, not another full automatic retry budget.
	checkpoint.ManualOnly = true
	for i := range checkpoint.Items {
		checkpoint.Items[i].FailureStage = ""
		checkpoint.Items[i].DownloadSince = time.Time{}
	}
	data, err := json.Marshal(checkpoint)
	if err != nil {
		return nil, err
	}
	encrypted, err := s.encryptSettingSecret(string(data))
	if err != nil {
		return nil, err
	}
	if err := s.repo.RequeueTaskMediaRecovery(task, encrypted); err != nil {
		if errors.Is(err, repository.ErrTaskStateConflict) {
			if latest, readErr := s.repo.TaskForUser(userID, task.ID); readErr == nil && (latest.Status == model.TaskStatusQueued || latest.Status == model.TaskStatusRunning || latest.Status == model.TaskStatusSucceeded) {
				return taskForOutput(*latest), nil
			}
		}
		return nil, err
	}
	next, err := s.repo.TaskForUser(userID, task.ID)
	if err != nil {
		return nil, err
	}
	return taskForOutput(*next), nil
}

// AdminRecoverTaskMedia 由管理员把“作品已生成但保存失败”的任务重新排队保存。
// 与用户重试不同：不受手动次数限制，重新给满自动重试窗口，并且可以处理已退款订单。
// 订单已退款时必须明确选择补扣（charge）或免除（waive）。
func (s *Service) AdminRecoverTaskMedia(actor *model.User, logID string, refundedBilling string) (result *model.Task, returnErr error) {
	if err := s.RequireAdmin(actor); err != nil {
		return nil, err
	}
	if s.IsDraining() {
		return nil, BadAuthRequest("服务正在维护，请稍后重试")
	}
	log, err := s.repo.APICallLog(strings.TrimSpace(logID))
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("请求日志不存在")
	}
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(log.TaskID) == "" {
		return nil, BadAuthRequest("该请求没有关联任务")
	}
	task, err := s.repo.Task(log.TaskID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("任务不存在")
	}
	if err != nil {
		return nil, err
	}
	if task.UserID != log.UserID {
		return nil, BadAuthRequest("请求与任务归属不一致")
	}
	billingStatus := ""
	refundedBilling = strings.TrimSpace(refundedBilling)
	defer func() {
		outcome := "requeued"
		if returnErr != nil {
			outcome = "failed"
		}
		_ = s.appendAdminAudit(actor, "api_log.recover_task_media", "api_call_log", log.ID, "人工恢复作品保存", map[string]any{
			"apiCallLogId": log.ID, "taskId": task.ID, "billingOrderId": task.BillingOrderID, "billingStatus": billingStatus,
			"refundedBilling": refundedBilling, "outcome": outcome, "error": errorString(returnErr),
		})
	}()
	if task.MediaRecoveryJSON == "" {
		return nil, BadAuthRequest("该任务没有作品恢复信息，请改用查询上游或 URL 转存")
	}
	if task.Status == model.TaskStatusQueued || task.Status == model.TaskStatusRunning || task.Status == model.TaskStatusSucceeded {
		return taskForOutput(*task), nil
	}
	if task.MediaStage == "partial" {
		return nil, BadAuthRequest("已按交付张数结算，请从任务详情下载已保存的图片")
	}
	if task.Status != model.TaskStatusFailed {
		return nil, BadAuthRequest("仅保存失败的作品可以恢复")
	}
	if task.BillingOrderID != "" {
		order, err := s.mediaRecoveryOrder(task)
		if err != nil {
			return nil, err
		}
		billingStatus = string(order.Status)
		if order.Status == model.BillingStatusRefunded {
			if order.TeamID != "" && refundedBilling == refundedBillingCharge {
				return nil, BadAuthRequest("团队订单已退款，不能自动补扣，请人工核对")
			}
			if refundedBilling != refundedBillingCharge && refundedBilling != refundedBillingWaive {
				return nil, BadAuthRequest("原订单已退款，请选择恢复后补扣或免除扣费")
			}
		} else {
			refundedBilling = ""
		}
	} else {
		refundedBilling = ""
	}
	checkpoint, err := s.decodeMediaCheckpoint(task)
	if err != nil {
		return nil, err
	}
	encrypted, err := s.prepareAdminMediaRecovery(checkpoint, task.BillingOrderID, refundedBilling)
	if err != nil {
		return nil, err
	}
	if err := s.repo.RequeueTaskMediaRecovery(task, encrypted); err != nil {
		if errors.Is(err, repository.ErrTaskStateConflict) {
			return nil, &AuthError{Status: 409, Message: "任务状态已变化，请刷新后重试"}
		}
		return nil, err
	}
	next, err := s.repo.Task(task.ID)
	if err != nil {
		return nil, err
	}
	return taskForOutput(*next), nil
}

func (s *Service) prepareAdminMediaRecovery(checkpoint *mediaCheckpoint, orderID, refundedBilling string) (string, error) {
	// 管理员恢复给一次完整的自动重试窗口。
	checkpoint.WaitingSince = time.Time{}
	checkpoint.ManualOnly = false
	checkpoint.RetryStage = ""
	for i := range checkpoint.Items {
		checkpoint.Items[i].FailureStage = ""
		checkpoint.Items[i].DownloadSince = time.Time{}
	}
	checkpoint.RefundedOrderID = ""
	if refundedBilling != "" {
		checkpoint.RefundedOrderID = orderID
	}
	checkpoint.Attempts, checkpoint.StartedAt, checkpoint.RefundedBilling = 0, time.Now(), refundedBilling
	data, err := json.Marshal(checkpoint)
	if err != nil {
		return "", err
	}
	return s.encryptSettingSecret(string(data))
}

func (s *Service) logMediaStage(task model.Task, stage string, started time.Time, err error) {
	status := model.ApiCallStatusSucceeded
	code, message := "", ""
	if err != nil {
		status = model.ApiCallStatusFailed
		code = "media_" + stage + "_failed"
		message = mediaFailureReason(stage, err)
		// 只附加存储服务返回的错误码和状态码，不写对象路径、URL 或凭据。
		if label := classifyStorageError(err).Label(); label != "" {
			message += "（存储返回 " + label + "）"
		} else if errors.Is(err, errStorageCircuitOpen) {
			message += "（存储熔断中，未直传）"
		}
	}
	if logErr := s.LogAPICall(model.ApiCallLog{UserID: task.UserID, TaskID: task.ID, BillingOrderID: task.BillingOrderID, ProviderRequestID: task.ProviderRequestID, Source: "backend-task", Capability: capabilityFromTaskType(task.Type), Model: task.Model, RequestKind: stage, Method: "INTERNAL", Path: "task/media/" + stage, Status: status, ErrorCode: code, Error: message, DurationMs: time.Since(started).Milliseconds()}); logErr != nil {
		_ = s.log(task.UserID, task.ID, "error", "记录作品保存阶段失败", logErr.Error())
	}
}

func (s *Service) mediaTempPath(name string) string {
	if !strings.HasPrefix(name, "result-") || filepath.Base(name) != name || strings.ContainsAny(name, `/\\`) {
		return ""
	}
	return filepath.Join(s.dataDir, "media-staging", name)
}

func (c *taskTerminalCoordinator) handleResultPersistenceFailureError(task *model.Task, err error) error {
	_, failure := c.handleResultPersistenceFailure(task, err)
	return failure
}

func retryableMediaRegistration(err error) bool {
	if errors.Is(err, driver.ErrBadConn) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return true
	}
	var pg interface{ SQLState() string }
	if errors.As(err, &pg) {
		switch pg.SQLState() {
		case "40001", "40P01", "55P03": // 序列化冲突、死锁、锁等待失败
			return true
		}
		return strings.HasPrefix(pg.SQLState(), "08")
	}
	return strings.Contains(strings.ToLower(err.Error()), "database is locked")
}

func (s *Service) finishTaskMediaRecovery(task *model.Task, result map[string]interface{}, err error) error {
	if errors.Is(err, errProtocolVideoArchiveQueued) {
		return s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, "作品已生成，等待归档", 0)
	}
	if err != nil {
		return s.handleMediaRecoveryFailure(task, err)
	}
	started := time.Now()
	if _, err = s.finalizeCharacterTurnaroundTask(*task, result); err == nil {
		var encoded []byte
		encoded, err = json.Marshal(result)
		if err == nil {
			err = s.saveTaskCompletionWithinStorageQuota(task, encoded, nil, false)
		}
	}
	s.logMediaStage(*task, "register", started, err)
	if err != nil {
		return s.handleMediaRecoveryFailure(task, &mediaRecoveryError{stage: "register", retryable: retryableMediaRegistration(err), cause: err})
	}
	settle := s.refundedMediaSettlement(task)
	s.cleanupMediaCheckpointFiles(task)
	return s.terminalCoordinator().handleSuccessWithSettlement(task, settle)
}

// refundedMediaSettlement 处理“订单已退款、作品后来交付成功”的结算。未退款订单返回
// nil，走常规结算。已退款订单只按管理员的决定补扣或免除，绝不静默重新扣费。
func (s *Service) refundedMediaSettlement(task *model.Task) func() error {
	if task.BillingOrderID == "" {
		return nil
	}
	order, err := s.repo.BillingOrder(task.BillingOrderID)
	if err != nil {
		// 读不到订单时交给常规结算报错，进入待核对并记录日志。
		return nil
	}
	if order.Status != model.BillingStatusRefunded {
		return nil
	}
	action := ""
	if checkpoint, err := s.decodeMediaCheckpoint(task); err == nil && mediaOrderAllowsDelivery(*task, *order, checkpoint) {
		action = checkpoint.RefundedBilling
	}
	return func() error {
		switch action {
		case refundedBillingCharge:
			if err := s.settleRecoveredBilling(task, task.ProviderRequestID); err != nil {
				return err
			}
			_ = s.log(task.UserID, task.ID, "info", "作品已恢复，管理员确认补扣原订单", "")
		case refundedBillingWaive:
			_ = s.log(task.UserID, task.ID, "info", "作品已恢复，管理员确认免除扣费", "")
		default:
			_ = s.log(task.UserID, task.ID, "warn", "作品已交付，但订单此前已退款，未自动补扣", "")
		}
		return nil
	}
}
