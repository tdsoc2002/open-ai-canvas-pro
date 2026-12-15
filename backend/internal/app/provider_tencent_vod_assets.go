package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
	"yingce/backend/internal/outbound"
	"yingce/backend/internal/protocol"

	"gorm.io/gorm"
)

const (
	tencentVODAPIVersion                 = "2018-07-17"
	tencentVODAPIRegion                  = "ap-guangzhou"
	tencentVODMaterialStatusNoFace       = "non_face"
	tencentVODMaterialCallTimeout        = 25 * time.Second
	tencentVODMaterialPollInterval       = 3 * time.Second
	tencentVODMaterialPollLimit          = 3 * time.Minute
	tencentVODMaterialBatchLimit         = 4 * time.Minute
	tencentVODMaterialWorkerSafetyMargin = 20 * time.Second
	tencentVODMaterialSubmitLeaseAge     = 45 * time.Second
	tencentVODMaterialPollLeaseAge       = 25 * time.Second
	tencentVODMaterialHeartbeatInterval  = 9 * time.Second
	tencentVODTerminalErrorPrefix        = "terminal:"
)

// 数据库 ark_private_asset_bindings 列宽约束：user_id<=36，asset_group_id<=120，ark_asset_id<=120。
var (
	tencentVODTaskIDPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,120}$`)
	tencentVODAssetIDPattern = regexp.MustCompile(`^asset-[A-Za-z0-9][A-Za-z0-9_-]{5,112}$`)
	tencentVODNoFacePattern  = regexp.MustCompile(`(?i)(?:no[_-]?face|\b(?:no (?:human |valid )?face(?:s)?(?: (?:is |was |were )?(?:detected|found))?|(?:human )?face(?:s)? (?:is |was |were )?not (?:found|detected)|does not contain (?:a |any |human )?face|not contain (?:a |any |human )?face|(?:cannot|can not|failed to|unable to) detect (?:a |any |human )?face(?:s)?)\b|未(?:检测|识别)到(?:有效)?人脸|没有(?:检测|识别)到(?:有效)?人脸|不包含人脸|无(?:有效)?人脸)`)
)

type tencentVODMaterialScope struct {
	projectKey string
	groupID    string
}

func buildTencentVODMaterialScope(config providerConfig) tencentVODMaterialScope {
	raw := fmt.Sprintf("%s\x00%d\x00%s", strings.TrimSpace(config.ChannelID), config.tencentVODAppID, strings.TrimSpace(config.APIKey))
	digest := sha256Hex([]byte(raw))
	return tencentVODMaterialScope{
		projectKey: fmt.Sprintf("tencent-vod:%d:%s", config.tencentVODAppID, digest[:16]),
		groupID:    "group-canvas-virtual-" + digest[:24],
	}
}

func isTencentVODVSConfig(config providerConfig) bool {
	return strings.TrimSpace(config.InterfaceType) == string(model.ChannelInterfaceTencentVODVS) &&
		config.ChannelID != "" &&
		config.tencentVODAppID > 0 &&
		strings.TrimSpace(config.APIKey) != "" &&
		strings.TrimSpace(config.SecretKey) != "" &&
		isTencentVODBaseURL(config.BaseURL)
}

func isValidTencentVODAssetURL(value string) bool {
	id, ok := strings.CutPrefix(strings.TrimSpace(value), "asset://")
	return ok && tencentVODAssetIDPattern.MatchString(id)
}

func normalizeTencentVODAssetID(raw string) string {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "asset://")
	if !tencentVODAssetIDPattern.MatchString(trimmed) {
		return ""
	}
	return trimmed
}

func tencentVODBindingOwnerID(userID string, resource *model.Resource) string {
	if id := strings.TrimSpace(userID); len(id) > 0 && len(id) <= 36 {
		return id
	}
	if resource != nil {
		if id := strings.TrimSpace(resource.UserID); len(id) > 0 && len(id) <= 36 {
			return id
		}
	}
	return ""
}

// prepareTencentVODMaterialReferences 对齐前代项目（td-api-gateway / canvas-plus）的生成前前置静默准备链路：
//  1. 拒绝客户端直接伪造或传入任何外部 asset:// 标识；
//  2. 按 (ChannelID, SubAppId, SecretId) 作用域复用缓存：active 直接替换为 asset://，non_face 直接保留原公网 URL；
//  3. 未登记的图片/视频调用腾讯 VOD CreateAigcMaterial（虚拟人物 IsRealPerson="False" + 确定性虚拟组），
//     先持久化素材 TaskId 再以 3 秒间隔查询 DescribeTaskDetail：
//     - 明确无脸（no_face）缓存为 non_face 并保留原 URL；
//     - 审核通过缓存为 active 并替换为 asset://asset-*；
//     - 任何前置准备失败均发生在 CreateAigcVideoTask 提交之前，按确定性未提交失败返回以保证预扣积分自动退回。
func (s *Service) prepareTencentVODMaterialReferences(ctx context.Context, userID string, input *canvasGenerationInput) error {
	if s == nil || s.repo == nil || input == nil || input.Mode != "video" || !isTencentVODVSConfig(input.Config) {
		return nil
	}
	if name, _ := tencentVODAdditionalVideoModel(input.Config.Model); name != "" {
		return nil
	}
	for _, group := range [][]providerMedia{input.ReferenceImages, input.ReferenceVideos, input.ReferenceAudios} {
		for _, item := range group {
			if strings.HasPrefix(strings.ToLower(strings.TrimSpace(item.URL)), "asset:") {
				return BadAuthRequest("不能直接提交腾讯素材标识")
			}
		}
	}
	if len(input.ReferenceImages) == 0 && len(input.ReferenceVideos) == 0 {
		return nil
	}

	scope := buildTencentVODMaterialScope(input.Config)
	needsRemotePrepare := false

	applyCached := func(items []providerMedia, isImage bool) {
		for index := range items {
			ref := &items[index]
			resourceID := arkPrivateAssetResourceID(*ref)
			if resourceID != "" {
				if binding, err := s.repo.ArkPrivateAssetBinding(resourceID, scope.projectKey); err == nil {
					switch binding.Status {
					case arkPrivateAssetStatusLive:
						if assetID := normalizeTencentVODAssetID(binding.ArkAssetID); assetID != "" {
							ref.URL = "asset://" + assetID
							ref.DataURL = ""
							continue
						}
					case tencentVODMaterialStatusNoFace:
						// 已明确判定无脸，直接保留 hydrate 后的普通公网 URL。
						continue
					}
				}
			}
			// 本地人脸检测明确无脸的图片直接走普通公网 URL，不向腾讯发起虚拟人像素材登记；
			// 检出人脸（hasFace=true）或后端直调未带检测结果（hasFace=nil）时默认走 AIGC 虚拟人像登记。
			if isImage && ref.HasFace != nil && !*ref.HasFace {
				continue
			}
			if resourceID != "" || strings.TrimSpace(ref.URL) != "" {
				needsRemotePrepare = true
			}
		}
	}

	applyCached(input.ReferenceImages, true)
	applyCached(input.ReferenceVideos, false)
	if !needsRemotePrepare {
		return nil
	}

	// 在 worker 整体墙钟截止前留出安全余量提前结束前置准备，避免触发 worker 级 DeadlineExceeded 误将账单标为待人工核对。
	batchDeadline := time.Now().Add(tencentVODMaterialBatchLimit)
	if workerDeadline, hasDeadline := ctx.Deadline(); hasDeadline {
		if safeCutoff := workerDeadline.Add(-tencentVODMaterialWorkerSafetyMargin); safeCutoff.Before(batchDeadline) {
			if time.Until(safeCutoff) < 5*time.Second {
				return providerTaskTerminalError{
					Status:  protocol.StatusFailed,
					Message: "腾讯 VOD 参考素材准备剩余时间不足，视频任务尚未提交，请稍后重试",
				}
			}
			batchDeadline = safeCutoff
		}
	}
	prepCtx, cancelPrep := context.WithDeadline(ctx, batchDeadline)
	defer cancelPrep()

	taskID := taskExecutionID(ctx)
	if taskID != "" {
		_ = s.repo.UpdateTaskProgress(taskID, "正在准备参考素材", 0)
	}

	type externalResult struct {
		assetID string
		noFace  bool
	}
	externalCache := make(map[string]externalResult)

	prepareGroup := func(items []providerMedia, assetType string) error {
		for index := range items {
			ref := &items[index]
			if isValidTencentVODAssetURL(ref.URL) {
				continue
			}
			if assetType == "Image" && ref.HasFace != nil && !*ref.HasFace {
				continue
			}
			resourceID := arkPrivateAssetResourceID(*ref)
			if resourceID != "" {
				assetID, noFace, err := s.ensureTencentVODResourceMaterial(prepCtx, userID, resourceID, assetType, scope, input.Config)
				if err != nil {
					return normalizeTencentVODMaterialPrepError(ctx, err)
				}
				if !noFace && assetID != "" {
					ref.URL = "asset://" + assetID
					ref.DataURL = ""
				}
				continue
			}
			rawURL := strings.TrimSpace(ref.URL)
			if rawURL == "" {
				continue
			}
			parsed, parseErr := url.Parse(rawURL)
			if parseErr != nil || parsed.Fragment != "" || outbound.ValidateTencentCOSBucketURL(parsed) != nil {
				return InvalidModelSelection("腾讯 VOD 参考素材须提供可公网访问的 HTTP(S) 链接")
			}
			cacheKey := assetType + "\x00" + rawURL
			res, exists := externalCache[cacheKey]
			if !exists {
				materialTaskID, err := submitTencentVODCreateMaterial(prepCtx, rawURL, assetType, scope.groupID, input.Config)
				if err != nil {
					if errors.Is(err, errTencentVODMaterialNoFace) {
						res = externalResult{noFace: true}
					} else {
						return normalizeTencentVODMaterialPrepError(ctx, err)
					}
				} else {
					assetID, pollErr := pollTencentVODMaterialUntilDone(prepCtx, materialTaskID, input.Config, tencentVODMaterialPollInterval, nil)
					if pollErr != nil {
						if errors.Is(pollErr, errTencentVODMaterialNoFace) {
							res = externalResult{noFace: true}
						} else {
							return normalizeTencentVODMaterialPrepError(ctx, pollErr)
						}
					} else {
						res = externalResult{assetID: assetID}
					}
				}
				externalCache[cacheKey] = res
			}
			if !res.noFace && res.assetID != "" {
				ref.URL = "asset://" + res.assetID
				ref.DataURL = ""
			}
		}
		return nil
	}

	if err := prepareGroup(input.ReferenceImages, "Image"); err != nil {
		return err
	}
	if err := prepareGroup(input.ReferenceVideos, "Video"); err != nil {
		return err
	}
	if taskID != "" {
		_ = s.repo.UpdateTaskProgress(taskID, "作品创作中", 0)
	}
	return nil
}

// normalizeTencentVODMaterialPrepError 将 CreateAigcVideoTask 提交前的素材准备错误收敛为确定性失败：
//  1. 保留父 ctx 的主动取消（用户取消任务）；
//  2. 保留业务 AppError（400 参数/审核提示）；
//  3. 其余控制面网络抖动或等待超限统一封装为 providerTaskTerminalError（且脱敏地址），
//     避免含 timeout/超时/connection reset 字样触发 billingFailureUncertain 导致未提交视频任务的预扣积分被误冻结。
func normalizeTencentVODMaterialPrepError(parentCtx context.Context, err error) error {
	if err == nil {
		return nil
	}
	if parentCtx != nil && errors.Is(parentCtx.Err(), context.Canceled) {
		return context.Canceled
	}
	var appErr *AppError
	if errors.As(err, &appErr) {
		return err
	}
	var terminal providerTaskTerminalError
	if errors.As(err, &terminal) {
		return err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return providerTaskTerminalError{
			Status:  protocol.StatusFailed,
			Message: "腾讯 VOD 参考素材准备等待过久，视频任务尚未提交，请稍后重试",
		}
	}
	if errors.Is(err, context.Canceled) {
		return providerTaskTerminalError{
			Status:  protocol.StatusFailed,
			Message: "腾讯 VOD 参考素材准备已中断，视频任务尚未提交，请稍后重试",
		}
	}
	msg := strings.TrimSpace(redactUpstreamAddress(err.Error()))
	if msg == "" {
		msg = "腾讯 VOD 参考素材准备失败，视频任务尚未提交，请稍后重试"
	}
	return providerTaskTerminalError{
		Status:  protocol.StatusFailed,
		Message: truncateRunes(msg, 300),
	}
}

var errTencentVODMaterialNoFace = errors.New("tencent vod material no face")

type tencentVODMaterialTerminalError struct {
	message string
}

func (e tencentVODMaterialTerminalError) Error() string {
	return e.message
}

// tencentVODMaterialUpstreamTaskError 标记上游 DescribeTaskDetail 已明确返回该素材任务失败或不存在，
// 落库时必须清空旧 AssetGroupID，防止后续重试死循环查询同一个已失败的旧 TaskId。
type tencentVODMaterialUpstreamTaskError struct {
	err error
}

func (e tencentVODMaterialUpstreamTaskError) Error() string {
	return e.err.Error()
}

func (e tencentVODMaterialUpstreamTaskError) Unwrap() error {
	return e.err
}

func isTencentVODTerminalBindingError(raw string) (string, bool) {
	msg, ok := strings.CutPrefix(strings.TrimSpace(raw), tencentVODTerminalErrorPrefix)
	return strings.TrimSpace(msg), ok && strings.TrimSpace(msg) != ""
}

func (s *Service) ensureTencentVODResourceMaterial(
	ctx context.Context,
	userID string,
	resourceID string,
	assetType string,
	scope tencentVODMaterialScope,
	config providerConfig,
) (assetID string, noFace bool, err error) {
	resource, err := assets.ReferenceResource(s.repo, userID, resourceID)
	if err != nil {
		return "", false, fmt.Errorf("读取腾讯 VOD 参考素材失败：%w", err)
	}
	if resource.Status != model.ResourceStatusReady {
		return "", false, errors.New("腾讯 VOD 参考素材尚未上传完成")
	}

	binding, err := s.repo.ArkPrivateAssetBinding(resource.ID, scope.projectKey)
	if err == nil {
		switch binding.Status {
		case arkPrivateAssetStatusLive:
			if id := normalizeTencentVODAssetID(binding.ArkAssetID); id != "" {
				return id, false, nil
			}
		case tencentVODMaterialStatusNoFace:
			return "", true, nil
		case arkPrivateAssetStatusFail:
			if msg, terminal := isTencentVODTerminalBindingError(binding.Error); terminal {
				return "", false, BadAuthRequest(msg)
			}
			// 若上次因本地轮询中断保留了未决的上游 TaskId，先立即回查一次；
			// 若上游确认该旧任务已失败或失效（非审核终态），则清空旧 TaskId 并直接重提新素材任务。
			if tencentVODTaskIDPattern.MatchString(strings.TrimSpace(binding.AssetGroupID)) {
				id, nf, resubmit, resumeErr := s.resumeExistingTencentVODMaterialTask(ctx, binding, config)
				if !resubmit {
					return id, nf, resumeErr
				}
			}
		case arkPrivateAssetStatusWait:
			if tencentVODTaskIDPattern.MatchString(strings.TrimSpace(binding.AssetGroupID)) {
				if time.Since(binding.UpdatedAt) < tencentVODMaterialPollLeaseAge {
					return s.waitForTencentVODMaterialBinding(ctx, binding, config)
				}
				id, nf, resubmit, resumeErr := s.resumeExistingTencentVODMaterialTask(ctx, binding, config)
				if !resubmit {
					return id, nf, resumeErr
				}
			}
		case arkPrivateAssetStatusNew:
			if time.Since(binding.UpdatedAt) < tencentVODMaterialSubmitLeaseAge {
				return s.waitForTencentVODMaterialBinding(ctx, binding, config)
			}
		}
		binding.UserID = tencentVODBindingOwnerID(userID, resource)
		binding.AssetGroupID = ""
		binding.ArkAssetID = ""
		binding.Status = arkPrivateAssetStatusNew
		binding.Error = ""
		if saveErr := s.repo.SaveArkPrivateAssetBinding(binding); saveErr != nil {
			return "", false, saveErr
		}
	} else if errors.Is(err, gorm.ErrRecordNotFound) {
		binding = &model.ArkPrivateAssetBinding{
			ID:          newID(),
			UserID:      tencentVODBindingOwnerID(userID, resource),
			ResourceID:  resource.ID,
			ProjectName: scope.projectKey,
			Status:      arkPrivateAssetStatusNew,
		}
		created, createErr := s.repo.CreateArkPrivateAssetBinding(binding)
		if createErr != nil {
			return "", false, createErr
		}
		if !created {
			binding, err = s.repo.ArkPrivateAssetBinding(resource.ID, scope.projectKey)
			if err != nil {
				return "", false, err
			}
			return s.waitForTencentVODMaterialBinding(ctx, binding, config)
		}
	} else {
		return "", false, err
	}

	resourceURL, err := s.providerResourceURL(resource, time.Now().Add(time.Hour))
	if err != nil {
		return "", false, s.saveTencentVODBindingFailure(binding, fmt.Errorf("生成腾讯 VOD 素材临时地址失败：%w", err))
	}
	materialTaskID, submitErr := submitTencentVODCreateMaterial(ctx, resourceURL, assetType, scope.groupID, config)
	if submitErr != nil {
		if errors.Is(submitErr, errTencentVODMaterialNoFace) {
			if saveErr := s.saveTencentVODBindingNoFace(binding); saveErr != nil {
				return "", false, saveErr
			}
			return "", true, nil
		}
		return "", false, s.saveTencentVODBindingFailure(binding, submitErr)
	}

	// 先持久化素材 TaskId（存入 AssetGroupID），即使中途重启也优先回查原任务，不盲目重复提交。
	binding.AssetGroupID = materialTaskID
	binding.Status = arkPrivateAssetStatusWait
	binding.Error = ""
	if err := s.repo.SaveArkPrivateAssetBinding(binding); err != nil {
		return "", false, err
	}
	return s.pollAndFinalizeTencentVODBinding(ctx, binding, config, tencentVODMaterialPollInterval)
}

func (s *Service) resumeExistingTencentVODMaterialTask(
	ctx context.Context,
	binding *model.ArkPrivateAssetBinding,
	config providerConfig,
) (assetID string, noFace bool, shouldResubmit bool, err error) {
	id, nf, pollErr := s.pollAndFinalizeTencentVODBinding(ctx, binding, config, 0)
	if pollErr == nil || nf {
		return id, nf, false, nil
	}
	var terminalErr tencentVODMaterialTerminalError
	var appErr *AppError
	if errors.As(pollErr, &terminalErr) || errors.As(pollErr, &appErr) {
		return "", false, false, pollErr
	}
	var upstreamErr tencentVODMaterialUpstreamTaskError
	if errors.As(pollErr, &upstreamErr) {
		// 旧素材任务在上游因临时拉取失败或任务过期而终止，允许当前请求立即重新提交新的 CreateAigcMaterial。
		return "", false, true, nil
	}
	return "", false, false, pollErr
}

func (s *Service) pollAndFinalizeTencentVODBinding(
	ctx context.Context,
	binding *model.ArkPrivateAssetBinding,
	config providerConfig,
	initialDelay time.Duration,
) (string, bool, error) {
	materialTaskID := strings.TrimSpace(binding.AssetGroupID)
	heartbeat := func() {
		binding.Status = arkPrivateAssetStatusWait
		binding.UpdatedAt = time.Now()
		_ = s.repo.SaveArkPrivateAssetBinding(binding)
	}
	assetID, err := pollTencentVODMaterialUntilDone(ctx, materialTaskID, config, initialDelay, heartbeat)
	if err != nil {
		if errors.Is(err, errTencentVODMaterialNoFace) {
			if saveErr := s.saveTencentVODBindingNoFace(binding); saveErr != nil {
				return "", false, saveErr
			}
			return "", true, nil
		}
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			// 调用方取消或到达批次等待时限时，上游素材任务仍在执行；保留 processing 与 AssetGroupID，
			// 避免误把正在等待同一素材的并发任务标为失败，也便于下次重试直接续查。
			return "", false, err
		}
		return "", false, s.saveTencentVODBindingFailure(binding, err)
	}
	binding.ArkAssetID = assetID
	binding.Status = arkPrivateAssetStatusLive
	binding.Error = ""
	if err := s.repo.SaveArkPrivateAssetBinding(binding); err != nil {
		return "", false, err
	}
	return assetID, false, nil
}

func (s *Service) waitForTencentVODMaterialBinding(
	ctx context.Context,
	binding *model.ArkPrivateAssetBinding,
	config providerConfig,
) (string, bool, error) {
	deadline := time.Now().Add(tencentVODMaterialPollLimit)
	for {
		latest, err := s.repo.ArkPrivateAssetBinding(binding.ResourceID, binding.ProjectName)
		if err != nil {
			return "", false, err
		}
		switch latest.Status {
		case arkPrivateAssetStatusLive:
			if id := normalizeTencentVODAssetID(latest.ArkAssetID); id != "" {
				return id, false, nil
			}
			return "", false, errors.New("腾讯 VOD AIGC 素材缓存缺少有效素材 ID")
		case tencentVODMaterialStatusNoFace:
			return "", true, nil
		case arkPrivateAssetStatusFail:
			if msg, terminal := isTencentVODTerminalBindingError(latest.Error); terminal {
				return "", false, BadAuthRequest(msg)
			}
			if clean := strings.TrimSpace(redactUpstreamAddress(latest.Error)); clean != "" {
				return "", false, errors.New(clean)
			}
			return "", false, errors.New("腾讯 VOD AIGC 素材准备失败")
		case arkPrivateAssetStatusWait:
			if tencentVODTaskIDPattern.MatchString(strings.TrimSpace(latest.AssetGroupID)) &&
				time.Since(latest.UpdatedAt) >= tencentVODMaterialPollLeaseAge {
				return s.pollAndFinalizeTencentVODBinding(ctx, latest, config, 0)
			}
		}
		if time.Now().After(deadline) {
			return "", false, errors.New("等待腾讯 VOD AIGC 素材准备耗时过长，请稍后重试")
		}
		if err := sleepContext(ctx, tencentVODMaterialPollInterval); err != nil {
			return "", false, err
		}
	}
}

func (s *Service) saveTencentVODBindingNoFace(binding *model.ArkPrivateAssetBinding) error {
	binding.Status = tencentVODMaterialStatusNoFace
	binding.AssetGroupID = ""
	binding.ArkAssetID = ""
	binding.Error = ""
	return s.repo.SaveArkPrivateAssetBinding(binding)
}

func (s *Service) saveTencentVODBindingFailure(binding *model.ArkPrivateAssetBinding, reason error) error {
	binding.Status = arkPrivateAssetStatusFail
	var upstreamErr tencentVODMaterialUpstreamTaskError
	if errors.As(reason, &upstreamErr) {
		// 上游素材任务已明确进入失败终态，清空旧 TaskId 以便下次重试可重新发起 CreateAigcMaterial。
		binding.AssetGroupID = ""
	}
	var terminalErr tencentVODMaterialTerminalError
	if errors.As(reason, &terminalErr) {
		binding.AssetGroupID = ""
		binding.Error = tencentVODTerminalErrorPrefix + terminalErr.message
		_ = s.repo.SaveArkPrivateAssetBinding(binding)
		return BadAuthRequest(terminalErr.message)
	}
	sanitized := truncateRunes(strings.TrimSpace(redactUpstreamAddress(reason.Error())), 500)
	binding.Error = sanitized
	_ = s.repo.SaveArkPrivateAssetBinding(binding)
	if sanitized != "" && sanitized != reason.Error() {
		return errors.New(sanitized)
	}
	return reason
}

func submitTencentVODCreateMaterial(
	ctx context.Context,
	sourceURL string,
	assetType string,
	groupID string,
	config providerConfig,
) (string, error) {
	cleanCtx, cancel := context.WithTimeout(withoutProviderAnalytics(ctx), tencentVODMaterialCallTimeout)
	defer cancel()

	vodConfig := config
	vodConfig.Headers = nil
	spec := protocol.RequestSpec{
		Method:      http.MethodPost,
		Path:        "/",
		OriginPath:  true,
		ContentType: "application/json; charset=utf-8",
		Headers: map[string]string{
			"Content-Type": "application/json; charset=utf-8",
			"X-TC-Action":  "CreateAigcMaterial",
			"X-TC-Version": tencentVODAPIVersion,
			"X-TC-Region":  tencentVODAPIRegion,
		},
		Auth: protocol.ManifestAuth{
			Type:        "tc3",
			Field:       "apiKey",
			SecretField: "secretKey",
			Service:     "vod",
			Region:      tencentVODAPIRegion,
		},
		Body: map[string]any{
			"SubAppId":         config.tencentVODAppID,
			"FileInfo":         map[string]any{"Type": "Url", "Url": strings.TrimSpace(sourceURL)},
			"AssetType":        assetType,
			"IsRealPerson":     "False",
			"GroupId":          groupID,
			"GroupName":        "AI virtual portraits",
			"GroupDescription": "AI virtual portraits",
			"AssetName":        "Canvas portrait reference",
		},
	}
	raw, err := executeProtocolRequest(cleanCtx, vodConfig, spec)
	if err != nil {
		return "", classifyTencentVODMaterialTransportError(err)
	}
	var envelope struct {
		Response *struct {
			RequestID string `json:"RequestId"`
			TaskID    string `json:"TaskId"`
			Error     *struct {
				Code    string `json:"Code"`
				Message string `json:"Message"`
			} `json:"Error"`
		} `json:"Response"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Response == nil {
		return "", errors.New("解析腾讯 VOD 素材登记响应失败")
	}
	if envelope.Response.Error != nil {
		return "", classifyTencentVODMaterialRejection(envelope.Response.Error.Code, envelope.Response.Error.Message)
	}
	taskID := strings.TrimSpace(envelope.Response.TaskID)
	if !tencentVODTaskIDPattern.MatchString(taskID) {
		return "", errors.New("腾讯 VOD 未返回有效的素材登记任务 ID")
	}
	return taskID, nil
}

func pollTencentVODMaterialUntilDone(
	ctx context.Context,
	materialTaskID string,
	config providerConfig,
	initialDelay time.Duration,
	onHeartbeat func(),
) (string, error) {
	cleanBaseCtx := withoutProviderAnalytics(ctx)
	vodConfig := config
	vodConfig.Headers = nil
	auth := protocol.ManifestAuth{
		Type:        "tc3",
		Field:       "apiKey",
		SecretField: "secretKey",
		Service:     "vod",
		Region:      tencentVODAPIRegion,
	}
	deadline := time.Now().Add(tencentVODMaterialPollLimit)
	lastHeartbeat := time.Now()
	delay := initialDelay
	for {
		if delay > 0 {
			if err := sleepContext(cleanBaseCtx, delay); err != nil {
				return "", err
			}
		}
		delay = tencentVODMaterialPollInterval
		if onHeartbeat != nil && time.Since(lastHeartbeat) >= tencentVODMaterialHeartbeatInterval {
			onHeartbeat()
			lastHeartbeat = time.Now()
		}
		callCtx, cancel := context.WithTimeout(cleanBaseCtx, tencentVODMaterialCallTimeout)
		spec := protocol.RequestSpec{
			Method:      http.MethodPost,
			Path:        "/",
			OriginPath:  true,
			ContentType: "application/json; charset=utf-8",
			Headers: map[string]string{
				"Content-Type": "application/json; charset=utf-8",
				"X-TC-Action":  "DescribeTaskDetail",
				"X-TC-Version": tencentVODAPIVersion,
				"X-TC-Region":  tencentVODAPIRegion,
			},
			Auth: auth,
			Body: map[string]any{
				"SubAppId": config.tencentVODAppID,
				"TaskId":   materialTaskID,
			},
		}
		raw, pollErr := executeProtocolRequest(callCtx, vodConfig, spec)
		cancel()
		if pollErr != nil {
			if errors.Is(cleanBaseCtx.Err(), context.Canceled) || errors.Is(cleanBaseCtx.Err(), context.DeadlineExceeded) {
				return "", cleanBaseCtx.Err()
			}
			if time.Now().Before(deadline) && isTransientTransportError(pollErr) {
				continue
			}
			if errors.Is(pollErr, context.DeadlineExceeded) {
				return "", errors.New("查询腾讯 VOD 素材登记状态响应过慢，视频任务尚未提交，请稍后重试")
			}
			return "", fmt.Errorf("查询腾讯 VOD 素材登记状态失败：%s", strings.TrimSpace(redactUpstreamAddress(pollErr.Error())))
		}
		assetID, done, statusErr := parseTencentVODDescribeMaterialTask(raw)
		if statusErr != nil {
			if errors.Is(statusErr, errTencentVODMaterialNoFace) {
				return "", errTencentVODMaterialNoFace
			}
			return "", tencentVODMaterialUpstreamTaskError{err: statusErr}
		}
		if done {
			return assetID, nil
		}
		if time.Now().After(deadline) {
			return "", errors.New("腾讯 VOD 素材登记等待耗时过长，请稍后重试")
		}
	}
}

func parseTencentVODDescribeMaterialTask(raw []byte) (assetID string, done bool, err error) {
	var envelope struct {
		Response *struct {
			Status string `json:"Status"`
			Error  *struct {
				Code    string `json:"Code"`
				Message string `json:"Message"`
			} `json:"Error"`
			CreateAigcMaterialTask *struct {
				Status     string `json:"Status"`
				ErrCode    *int   `json:"ErrCode"`
				ErrCodeExt string `json:"ErrCodeExt"`
				Message    string `json:"Message"`
				Output     struct {
					AssetID string `json:"AssetId"`
				} `json:"Output"`
			} `json:"CreateAigcMaterialTask"`
		} `json:"Response"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Response == nil {
		return "", false, errors.New("解析腾讯 VOD 素材任务详情失败")
	}
	if envelope.Response.Error != nil {
		return "", false, classifyTencentVODMaterialRejection(envelope.Response.Error.Code, envelope.Response.Error.Message)
	}
	task := envelope.Response.CreateAigcMaterialTask
	if task == nil {
		top := strings.ToUpper(strings.TrimSpace(envelope.Response.Status))
		if top == "" || top == "WAITING" || top == "PROCESSING" || top == "PENDING" {
			return "", false, nil
		}
		return "", false, fmt.Errorf("腾讯 VOD 素材登记任务状态异常：%s", top)
	}
	if task.ErrCode != nil && *task.ErrCode != 0 {
		return "", false, classifyTencentVODMaterialRejection(task.ErrCodeExt, task.Message)
	}
	status := strings.ToUpper(strings.TrimSpace(firstNonEmpty(task.Status, envelope.Response.Status)))
	switch status {
	case "", "WAITING", "PROCESSING", "PENDING":
		return "", false, nil
	case "FINISH":
		if task.ErrCode == nil {
			return "", false, errors.New("腾讯 VOD 素材登记已完成但缺少错误码确认")
		}
		id := normalizeTencentVODAssetID(task.Output.AssetID)
		if id == "" {
			return "", false, errors.New("腾讯 VOD 素材登记已完成但未返回有效的 AssetId")
		}
		return id, true, nil
	default:
		return "", false, classifyTencentVODMaterialRejection(task.ErrCodeExt, firstNonEmpty(task.Message, status))
	}
}

func classifyTencentVODMaterialTransportError(err error) error {
	if errors.Is(err, context.Canceled) {
		return err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errors.New("连接腾讯 VOD 素材服务响应过慢，视频任务尚未提交，请稍后重试")
	}
	var httpErr providerHTTPError
	if errors.As(err, &httpErr) && strings.TrimSpace(httpErr.Body) != "" {
		var envelope struct {
			Response *struct {
				Error *struct {
					Code    string `json:"Code"`
					Message string `json:"Message"`
				} `json:"Error"`
			} `json:"Response"`
		}
		if json.Unmarshal([]byte(httpErr.Body), &envelope) == nil && envelope.Response != nil && envelope.Response.Error != nil {
			return classifyTencentVODMaterialRejection(envelope.Response.Error.Code, envelope.Response.Error.Message)
		}
	}
	return fmt.Errorf("提交腾讯 VOD 素材登记失败：%s", strings.TrimSpace(redactUpstreamAddress(err.Error())))
}

func classifyTencentVODMaterialRejection(code string, message string) error {
	combined := strings.TrimSpace(code + " " + message)
	lower := strings.ToLower(combined)
	if tencentVODNoFacePattern.MatchString(combined) {
		return errTencentVODMaterialNoFace
	}
	if strings.Contains(lower, "may contain real person") ||
		strings.Contains(lower, "inputimagesensitivecontentdetected") ||
		strings.Contains(lower, "privacyinformation") {
		return tencentVODMaterialTerminalError{
			message: "参考素材疑似包含真实人物肖像，未通过虚拟人物素材审核，请更换为 AI 生成的虚拟角色素材",
		}
	}
	if strings.Contains(lower, "aspect ratio") && strings.Contains(lower, "0.4") && strings.Contains(lower, "2.5") {
		return tencentVODMaterialTerminalError{
			message: "参考图片宽高比需在 0.4 到 2.5 之间，请裁剪或调整比例后重试",
		}
	}
	for _, marker := range []string{"auth", "permission", "signature", "credential", "subappid"} {
		if strings.Contains(lower, marker) {
			return errors.New("腾讯 VOD 渠道账户素材库权限或应用配置不可用，请联系管理员检查渠道权限")
		}
	}
	for _, marker := range []string{"moderation", "safety", "contentfilter", "content_filter", "审核", "违规"} {
		if strings.Contains(lower, marker) {
			return tencentVODMaterialTerminalError{
				message: "参考素材未通过模型服务内容安全审核，请调整素材后重试",
			}
		}
	}
	sanitized := strings.TrimSpace(redactUpstreamAddress(firstNonEmpty(strings.TrimSpace(message), strings.TrimSpace(code), "未知原因")))
	return fmt.Errorf("腾讯 VOD 参考素材登记未通过（%s）", truncateRunes(sanitized, 160))
}
