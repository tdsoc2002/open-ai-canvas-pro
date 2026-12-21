package app

import (
	"context"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/platform"
	"yingce/backend/internal/protocol"

	"github.com/jackc/pgx/v5/pgconn"
)

const newAPIChannel2TaskSyncMaxAge = 5 * time.Minute

// taskWorkerCoordinator 收敛任务领取、租约维护和执行结果落库，避免 Service 同时承担 worker 生命周期与业务命令。
type taskWorkerCoordinator struct {
	service *Service
}

const (
	workerSlotLeaseDuration = time.Minute
	taskLeaseDuration       = 45 * time.Second
	taskLeaseInterval       = taskLeaseDuration / 3
)

func newTaskWorkerCoordinator(service *Service) *taskWorkerCoordinator {
	return &taskWorkerCoordinator{service: service}
}

func (s *Service) taskWorker() *taskWorkerCoordinator {
	if s.taskWorkerCoordinator != nil {
		return s.taskWorkerCoordinator
	}
	// 部分单元测试直接构造 Service 字面量；延迟创建保持这些测试和内部工具兼容。
	return newTaskWorkerCoordinator(s)
}

// wakeTaskDispatcher lets newly persisted work enter execution immediately;
// the periodic scan remains the cross-process and missed-notification recovery path.
func (s *Service) wakeTaskDispatcher() {
	if s == nil || s.taskDispatcherWake == nil {
		return
	}
	select {
	case s.taskDispatcherWake <- struct{}{}:
	default:
	}
}

func (s *Service) startDeliveryScan(name string, interval time.Duration, wake <-chan struct{}, scan func(context.Context, time.Time) error) {
	s.runWorkerLoop(func(ctx context.Context) {
		first := interval
		if wake != nil {
			first = 0
		}
		timer := time.NewTimer(first)
		defer timer.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-timer.C:
			case <-wake:
			}
			if !s.IsDraining() && ctx.Err() == nil {
				if err := scan(ctx, time.Now()); err != nil && ctx.Err() == nil {
					log.Printf("delivery scan failed queue=%s error_type=%T", name, err)
				}
			}
			timer.Reset(interval)
		}
	})
}

func (w *taskWorkerCoordinator) start(ctx context.Context) {
	s := w.service
	s.startTextReplayCleanup(ctx)
	s.startCanvasMutationReceiptCleanup(ctx)
	s.startDeliveryScan("canvas", 5*time.Second, s.canvasDeliveryWake, s.scanCanvasTaskDeliveries)
	// 巡检和每种原件恢复使用独立执行通道，慢视频不阻塞图片或画布。
	cursor := s.readMediaAuditCursor()
	s.startDeliveryScan("audit", time.Minute, nil, func(ctx context.Context, _ time.Time) error { return s.advanceMediaAudit(ctx, &cursor) })
	for range 2 {
		for _, kind := range []string{"image", "video", "audio"} {
			s.startDeliveryScan(kind, 5*time.Second, nil, func(ctx context.Context, _ time.Time) error { return s.processDueMediaOutputs(ctx, kind) })
		}
	}
	s.startSiteTrafficCleanup(ctx)
	s.startProviderCancellationReconciliation(ctx)
	s.startBillingReviewAudit(ctx)
	s.runWorkerLoop(func(ctx context.Context) {
		slots := make(chan struct{}, maxChannelConcurrencyLimit)
		archiveSlots := make(chan struct{}, platform.MaxVideoArchiveConcurrency)
		dispatch := func() {
			if ctx.Err() != nil || s.IsDraining() {
				return
			}
			setting, err := s.runtimeConcurrencySetting()
			if err != nil {
				log.Printf("task dispatch paused: stage=runtime_policy worker_id=%s error=%v", s.workerID, err)
				return
			}
			w.dispatchPool(ctx, slots, setting, false)
			w.dispatchPool(ctx, archiveSlots, setting, true)
		}

		dispatch()
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-s.taskDispatcherWake:
				dispatch()
			case <-ticker.C:
				dispatch()
			}
		}
	})
}

// 归档由每个实例单独限流。两类任务都由同一数据库租约保护，只有普通任务占用集群 Worker 名额。
func (w *taskWorkerCoordinator) dispatchPool(ctx context.Context, slots chan struct{}, setting RuntimeTaskPolicy, videoArchive bool) {
	s := w.service
	limit := setting.WorkerConcurrency
	if videoArchive {
		limit = setting.VideoSaveConcurrency
	}
	for range limit - len(slots) {
		if ctx.Err() != nil || s.IsDraining() {
			return
		}
		var globalSlot *platform.SlotLease
		var owner string
		if videoArchive {
			owner = s.workerID + ":" + newID()
		} else {
			slot, acquired, err := s.coordinator.AcquireLease(ctx, "workers", limit, workerSlotLeaseDuration)
			if err != nil || !acquired {
				if err != nil {
					log.Printf("task dispatch paused: stage=global_slot worker_id=%s error=%v", s.workerID, err)
				}
				return
			}
			globalSlot, owner = slot, slot.Token()
		}

		claimCtx, cancelClaim := context.WithTimeout(ctx, 5*time.Second)
		repo := s.repo.WithContext(claimCtx)
		var task *model.Task
		var err error
		if videoArchive {
			task, err = repo.ClaimNextVideoArchive(owner, taskLeaseDuration)
		} else {
			task, err = repo.ClaimNextTask(owner, taskLeaseDuration, setting.ModelConcurrencyLimits...)
		}
		cancelClaim()
		if err != nil || task == nil {
			if globalSlot != nil {
				globalSlot.Release()
			}
			if err != nil {
				log.Printf("task dispatch paused: stage=claim worker_id=%s error=%v", s.workerID, err)
			}
			return
		}
		slots <- struct{}{}
		release := func() {
			<-slots
			if globalSlot != nil {
				globalSlot.Release()
			}
		}
		started := s.runWorkerTask(func() {
			defer s.wakeTaskDispatcher()
			defer release()
			if err := w.processClaimedTask(task, globalSlot); err != nil {
				_ = s.log(task.UserID, task.ID, "error", "后台任务处理失败", err.Error())
			}
			s.wakeDramaAfterTask(task.ID, task.InputJSON)
		})
		if !started {
			release()
			_ = s.repo.ReleaseTaskLease(task.ID, task.LeaseOwner)
			return
		}
	}
}

func (w *taskWorkerCoordinator) processNextTask() error {
	s := w.service
	policy, err := s.RuntimePolicy()
	if err != nil {
		return err
	}
	owner := s.workerID + ":" + newID()
	task, err := s.repo.ClaimNextTask(owner, taskLeaseDuration, policy.Task.ModelConcurrencyLimits...)
	if err == nil && task == nil {
		task, err = s.repo.ClaimNextVideoArchive(owner, taskLeaseDuration)
	}
	if err != nil || task == nil {
		return err
	}
	return w.processClaimedTask(task, nil)
}

func (w *taskWorkerCoordinator) processClaimedTask(task *model.Task, globalSlot *platform.SlotLease) error {
	s := w.service
	terminal := s.terminalCoordinator()
	policyCtx, cancelPolicy := context.WithTimeout(context.Background(), 3*time.Second)
	reader := &Service{repo: s.repo.WithContext(policyCtx)}
	policy, err := reader.RuntimePolicy()
	cancelPolicy()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), taskExecutionTimeout(task, policy.Task))
	defer cancel()
	leaseDone := make(chan struct{})
	leaseLost := make(chan error, 1)
	if task.LeaseOwner != "" || globalSlot != nil {
		if task.LeaseOwner == "" || task.LeaseExpiresAt == nil || !task.LeaseExpiresAt.After(time.Now()) {
			return errors.New("任务租约已失效")
		}
		taskID, leaseOwner, expires := task.ID, task.LeaseOwner, *task.LeaseExpiresAt
		go func() {
			err := maintainTaskLease(ctx, expires, leaseDone, func(renewCtx context.Context) error {
				if globalSlot != nil {
					if err := globalSlot.Renew(renewCtx); err != nil {
						return err
					}
				}
				return s.repo.WithContext(renewCtx).RenewTaskLease(taskID, leaseOwner, taskLeaseDuration)
			})
			if err != nil {
				leaseLost <- err
				cancel()
			}
		}()
	}
	defer close(leaseDone)
	// 回查已提交的上游任务（分离式回查每 15 秒领取一次）不再重复记“开始处理”，避免淹没任务日志。
	if task.ProviderRequestID == "" || task.PollStage != "poll" {
		_ = s.log(task.UserID, task.ID, "info", "后端任务开始处理", "")
	}
	s.registerActiveTask(task.ID, cancel)
	defer s.unregisterActiveTask(task.ID)
	// 取消请求可能在任务领取和注册 worker context 之间到达；再次读取终态
	// 可以避免这种极窄窗口仍然向上游发起调用。
	if latest, latestErr := s.repo.Task(task.ID); latestErr == nil && latest.Status == model.TaskStatusCancelled {
		return terminal.handleAlreadyCancelled(*latest)
	}

	// 时间线转写由本地 whisper.cpp 执行，不经计费与模型渠道路由，
	// 在进入通用生成流程前按类型分叉到独立执行器。
	if task.Type == model.TaskTypeTimelineTranscription {
		return w.processTimelineTranscription(task, ctx)
	}
	if task.Type == model.TaskTypeTimelineRender {
		return w.processTimelineRender(task, ctx)
	}
	if err := s.restorePendingMediaCheckpoint(task); err != nil {
		if isCanvasMediaResult(*task) && task.MediaRecoveryJSON == "" {
			return errors.Join(err, s.repo.MarkMissingMediaCheckpoint(task))
		}
		return err
	}
	if task.MediaStage == "checkpoint_missing" && task.MediaRecoveryJSON == "" {
		return s.handleMediaRecoveryFailure(task, &mediaRecoveryError{stage: "checkpoint", cause: errors.New("归档恢复记录不可用")})
	}
	if task.MediaRecoveryJSON != "" {
		result, recoveryErr := s.resumeTaskMedia(ctx, task)
		return s.finishTaskMediaRecovery(task, result, recoveryErr)
	}
	if waiting, err := w.deferPollWithoutBoundRelease(task); waiting {
		return err
	}

	// Creation and manual retry admission can precede execution by a long time.
	// Re-read the feature policy before preparing or dispatching a model route.
	decryptedInput, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return err
	}
	var admissionInput map[string]any
	if err := json.Unmarshal([]byte(decryptedInput), &admissionInput); err != nil {
		return err
	}
	if task.ProviderRequestID == "" && task.PollStage != "accepted" && task.PollStage != "poll" {
		if teamID, ok := model.TeamIDFromContentKey(task.UserID); ok {
			if err := s.authorizeQueuedTeamTask(task, teamID); err != nil {
				return terminal.markPreparationFailure(task, "团队授权不可用", err, task.Attempts > 1, "团队授权已失效")
			}
		} else if _, teamAgent := model.TeamAgentMembershipID(task.UserID); teamAgent {
			if err := s.requireCloudAgentAccess(task.UserID); err != nil {
				return terminal.markPreparationFailure(task, "团队授权不可用", err, task.Attempts > 1, "团队授权已失效")
			}
		}
		if featureErr := s.requireTaskGenerationFeatures(task.UserID, task.ProjectID, task.Type, task.Operation, task.WorkbenchKind, admissionInput); featureErr != nil {
			attempts, readErr := s.repo.RouteAttempts(task.ID, task.RouteRun)
			if readErr != nil {
				return readErr
			}
			submitted := false
			for _, attempt := range attempts {
				if attempt.DispatchState == "accepted" || attempt.DispatchState == "submission_unknown" {
					submitted = true
				}
			}
			// Submitted work keeps its original polling and result-persistence path.
			if !submitted {
				uncertain := s.taskBilling().BillingFailureRequiresReview(task.BillingOrderID, task.ID, featureErr)
				if len(attempts) == 0 && task.RouteRun <= 1 && task.Attempts > 1 {
					uncertain = true
				}
				return terminal.markPreparationFailure(task, "功能暂未开放", featureErr, uncertain, "功能已关闭，上游请求未发出")
			}
		}
	}
	if err := rejectPersonalTaskProvider(admissionInput); err != nil {
		// A reclaimed task may already have submitted upstream. Keep the existing
		// review path for that evidence; only an unsent reservation is refundable.
		attempts, readErr := s.repo.RouteAttempts(task.ID, task.RouteRun)
		uncertain := readErr != nil || task.ProviderRequestID != "" || s.taskBilling().BillingFailureRequiresReview(task.BillingOrderID, task.ID, err)
		for _, attempt := range attempts {
			if attempt.DispatchState == "accepted" || attempt.DispatchState == "submission_unknown" {
				uncertain = true
			}
		}
		// Legacy tasks without an explicit new retry run retain their conservative
		// submission handling, as in createDirectTaskAttempt.
		if len(attempts) == 0 && task.RouteRun <= 1 && task.Attempts > 1 {
			uncertain = true
		}
		return terminal.markPreparationFailure(task, "渠道不可用", errors.Join(err, readErr), uncertain, "个人渠道已移除，上游请求未发出")
	}

	// 回查已提交的上游任务：领取时保留了上一轮的上游阶段与进度，这里不重置为“作品创作中”。
	resumedStage, resumedProgress := "", task.Progress
	if task.ProviderRequestID != "" {
		resumedStage = strings.TrimSpace(task.Stage)
	}
	task.Stage = "调用生成模型"
	task.Progress = 35
	if taskUsesUpstreamReportedProgress(task.Type) {
		// 图片/视频百分比只能来自供应商状态响应。连接和提交阶段只展示文案，
		// 不能再用统一的 35% 冒充真实生成进度。
		task.Stage = "作品创作中"
		task.Progress = 0
	}
	if resumedStage != "" {
		task.Stage, task.Progress = resumedStage, resumedProgress
	}
	if err := s.repo.UpdateTaskProgressForLease(task.ID, task.LeaseOwner, task.Stage, task.Progress); err != nil {
		return fmt.Errorf("更新任务进度失败，任务暂未调用上游：%w", err)
	}
	routeAttempt, err := s.beginTaskRouteAttempt(task)
	if err != nil {
		return terminal.markPreparationFailure(task, "路由准备失败", err, isRouteDispatchUncertain(err), "路由准备失败，上游请求未发出")
	}
	if task.Status == model.TaskStatusQueued {
		return nil
	}
	if err := s.taskBilling().MarkBillingRunning(task.BillingOrderID); err != nil {
		uncertain := task.ProviderRequestID != "" || s.taskBilling().BillingFailureRequiresReview(task.BillingOrderID, task.ID, err)
		if routeAttempt != nil && (routeAttempt.DispatchState == "accepted" || routeAttempt.DispatchState == "submission_unknown") {
			uncertain = true
		}
		return terminal.markPreparationFailure(task, "计费准备失败", err, uncertain, "计费准备失败，上游请求未发出")
	}
	routeResult, stateErr := s.routeExecutor().execute(ctx, task, routeAttempt)
	if stateErr != nil || task.Status == model.TaskStatusQueued {
		return stateErr
	}
	select {
	case leaseErr := <-leaseLost:
		return fmt.Errorf("任务租约失效，停止保存上游结果：%w", leaseErr)
	default:
	}
	result, canvasOps, err := routeResult.result, routeResult.canvasOps, routeResult.err
	latestMedia, readErr := s.repo.Task(task.ID)
	if readErr != nil {
		return readErr
	}
	task.MediaRecoveryJSON, task.MediaStage = latestMedia.MediaRecoveryJSON, latestMedia.MediaStage
	task.ProviderRequestID, task.PollStage = latestMedia.ProviderRequestID, latestMedia.PollStage
	var deliveryFailure *mediaRecoveryError
	if task.MediaRecoveryJSON != "" || errors.As(err, &deliveryFailure) {
		return s.finishTaskMediaRecovery(task, result, err)
	}
	providerSucceeded := routeResult.providerSucceeded
	if err == nil {
		result, err = s.persistGeneratedMediaResult(task.UserID, result)
	}
	if err == nil {
		_, err = s.finalizeCharacterTurnaroundTask(*task, result)
	}
	if err != nil {
		channelSlotFailedBeforeRequest := false
		if code, _ := ChannelSlotFailureDetails(err); code != "" {
			channelSlotFailedBeforeRequest = true
		}
		// 续租使用独立 context；执行超时不能覆盖真实租约失效，否则旧 worker
		// 可能在新 worker 接管后继续结算或写入终态。
		deadlineExpired := errors.Is(ctx.Err(), context.DeadlineExceeded)
		select {
		case leaseErr := <-leaseLost:
			_ = s.log(task.UserID, task.ID, "warn", "任务租约失效，等待其他 worker 恢复", leaseErr.Error())
			return leaseErr
		default:
		}
		decryptedInput, decryptErr := s.decryptTaskInputJSON(task.InputJSON)
		if decryptErr == nil && s.shouldDeferProviderTask(*task, decryptedInput, err) {
			stage := "后台仍在生成"
			message := "前台等待结束，上游任务仍在生成，将继续回查原任务"
			if strings.HasPrefix(task.Type, "canvas_image") {
				stage = "后台仍在生成图片"
				message = "前台等待结束，上游图片仍在生成，将继续回查原任务"
			}
			delay := detachedProviderPollDelay
			var pendingErr providerStatePendingError
			var channelErr providerChannelReadError
			if errors.As(err, &channelErr) {
				stage = "等待恢复原渠道配置"
				message = ""
				delay = time.Minute
				if task.Stage != stage {
					_ = s.log(task.UserID, task.ID, "warn", stage, fmt.Sprintf("%s（%T）", channelErr.Error(), channelErr.cause))
				}
			}
			if errors.As(err, &pendingErr) {
				stage = "等待上游任务同步"
				message = "上游任务状态暂未同步，将继续回查原任务"
				if pendingErr.Detached {
					stage = pendingErr.Stage
					message = ""
					if pendingErr.PollDelay > 0 {
						delay = pendingErr.PollDelay
					}
				}
			}
			if deferErr := s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, stage, delay); deferErr != nil {
				return deferErr
			}
			// 分离式回查每 15 秒一轮，只在首次转入后台回查时记录日志。
			if channelErr.cause == nil && (message != "" || task.PollStage == "accepted") {
				_ = s.log(task.UserID, task.ID, "info", firstNonEmpty(message, "上游已收单，释放执行位并按间隔回查原任务"), stage)
			}
			return nil
		}
		var detachedErr providerStatePendingError
		if errors.As(err, &detachedErr) && detachedErr.Detached {
			if providerTaskWaitExpired(*task, time.Now()) {
				err = fmt.Errorf("上游任务等待超过 %d 小时仍未完成，已停止自动查询，请在渠道侧确认任务 %s 的状态。", int(detachedProviderTaskMaxAge.Hours()), detachedErr.TaskID)
			} else {
				err = fmt.Errorf("上游已受理，但宿主无法继续回查，请在原渠道核对任务 %s；请勿重复提交。", detachedErr.TaskID)
			}
		} else if isVideoTaskType(task.Type) && newAPIChannel2TaskSyncExpired(*task, err, time.Now()) {
			err = errors.New("上游任务长时间未同步，已停止自动查询，请确认渠道任务状态后重试。")
		}
		if errors.Is(err, context.DeadlineExceeded) || deadlineExpired {
			// 画布 Agent 的单步超时是可恢复事件（运行期会关思考重试同一步），
			// 因此必须与"任务执行超时"区分开，否则只能整轮判死。
			if cloudAgentModelOperation(task) {
				err = agentModelFailure(agentModelFailureStepTimeout, errors.New(cloudAgentStepTimeoutError+"，已中止这一步"))
			} else {
				err = errors.New(taskTimeoutMessage(task.Type))
			}
		}
		return terminal.handleExecutionFailure(task, err, providerSucceeded, channelSlotFailedBeforeRequest)
	}
	latest, err := s.repo.Task(task.ID)
	if err != nil {
		return err
	}
	if latest.Status == model.TaskStatusCancelled {
		return terminal.handleCancelledResult(*latest)
	}
	resultJSON, err := json.Marshal(result)
	if err != nil {
		_, terminalErr := terminal.handleResultPersistenceFailure(task, fmt.Errorf("序列化任务结果失败：%w", err))
		return terminalErr
	}
	opsJSON, err := json.Marshal(canvasOps)
	if err != nil {
		_, terminalErr := terminal.handleResultPersistenceFailure(task, fmt.Errorf("序列化画布操作失败：%w", err))
		return terminalErr
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, resultJSON, opsJSON, len(canvasOps) > 0); err != nil {
		_, terminalErr := terminal.handleResultPersistenceFailure(task, err)
		return terminalErr
	}
	return terminal.handleSuccess(task)
}

func taskUsesUpstreamReportedProgress(taskType string) bool {
	return taskType == "canvas_image" || taskType == "canvas_video" || strings.HasPrefix(taskType, "video_")
}

func taskFailureMessage(err error) string {
	if err == nil {
		return "任务处理失败"
	}
	message := err.Error()
	if denied := speechResourceDeniedUserMessage(message); denied != "" {
		return denied
	}
	return truncateRunes(redactUpstreamAddress(message), 2_000)
}

// 仅重试续租，绝不重放生成请求。未收到确认时，仍以上次成功续租的截止时间为界。
func maintainTaskLease(ctx context.Context, expires time.Time, done <-chan struct{}, renew func(context.Context) error) error {
	delay := min(taskLeaseInterval, time.Until(expires)-2*taskLeaseInterval)
	timer := time.NewTimer(delay)
	defer timer.Stop()
	var lastErr error
	for {
		select {
		case <-done:
			return nil
		case <-timer.C:
		}
		started := time.Now()
		if !started.Before(expires) {
			return errors.Join(errors.New("任务租约续期超时"), lastErr)
		}
		renewCtx, cancel := taskLeaseRenewContext(ctx, expires)
		err := renew(renewCtx)
		cancel()
		if !time.Now().Before(expires) {
			return errors.Join(errors.New("任务租约续期超时"), context.DeadlineExceeded, err)
		}
		if err == nil {
			// 两个租约均已确认。以发起时刻计算，避免把网络耗时加到租期上。
			expires = started.Add(taskLeaseDuration)
			delay, lastErr = taskLeaseInterval, nil
		} else {
			if !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, driver.ErrBadConn) && !pgconn.Timeout(err) && !isTransientTransportError(err) {
				return err
			}
			delay = time.Second
			if lastErr != nil {
				delay = 2 * time.Second
			}
			lastErr = err
		}
		timer.Reset(min(delay, time.Until(expires)))
	}
}

// 任务执行超时后还要写入终态，续租独立于执行上下文，但不能超过已知租期。
func taskLeaseRenewContext(parent context.Context, expires time.Time) (context.Context, context.CancelFunc) {
	deadline := time.Now().Add(5 * time.Second)
	if expires.Before(deadline) {
		deadline = expires
	}
	return context.WithDeadline(context.WithoutCancel(parent), deadline)
}

// taskExecutionTimeout 解析一次任务的执行墙钟：画布 Agent 的单步调用可以配秒级超时
// （AgentStepTimeoutSeconds），没配时沿用文本任务超时。秒级粒度是必要的——一轮里每一步
// 都是分钟级的调用，分钟粒度改不动"某一步卡住"的体验。
// 超时会记录单步超时原因，运行期据此关思考重试同一步，
// 而不是把整轮判死（见 cloud_agent_step_timeout.go）。
func taskExecutionTimeout(task *model.Task, policy RuntimeTaskPolicy) time.Duration {
	if task != nil && cloudAgentModelOperation(task) && policy.AgentStepTimeoutSeconds > 0 {
		return time.Duration(policy.AgentStepTimeoutSeconds) * time.Second
	}
	if task == nil {
		return time.Duration(policy.DefaultTimeoutMinutes) * time.Minute
	}
	return taskExecutionTimeoutWithPolicy(task.Type, policy)
}

func taskExecutionTimeoutWithPolicy(taskType string, policy RuntimeTaskPolicy) time.Duration {
	switch {
	case strings.HasPrefix(taskType, "canvas_video") || strings.HasPrefix(taskType, "video_"):
		return max(time.Duration(policy.VideoTimeoutMinutes)*time.Minute, 5*time.Minute)
	case strings.HasPrefix(taskType, "canvas_image"):
		return time.Duration(policy.ImageTimeoutMinutes) * time.Minute
	case strings.HasPrefix(taskType, "canvas_audio"):
		return time.Duration(policy.AudioTimeoutMinutes) * time.Minute
	case strings.HasPrefix(taskType, "canvas_text"):
		return time.Duration(policy.TextTimeoutMinutes) * time.Minute
	case taskType == model.TaskTypeTimelineTranscription:
		// 本地转写受媒体时长影响，给出独立宽松超时。
		return 20 * time.Minute
	case taskType == model.TaskTypeTimelineRender:
		// 渲染是整条时间线的重编码，耗时随长度线性增长。
		return 60 * time.Minute
	default:
		return time.Duration(policy.DefaultTimeoutMinutes) * time.Minute
	}
}

func (w *taskWorkerCoordinator) deferPollWithoutBoundRelease(task *model.Task) (bool, error) {
	if task.ProviderRequestID == "" || (task.PollStage != "accepted" && task.PollStage != "poll") || task.ProtocolBindingJSON == "" || providerTaskWaitExpired(*task, time.Now()) {
		return false, nil
	}
	binding, err := decodeTaskProtocolBinding(task.ProtocolBindingJSON)
	if err != nil {
		return false, nil
	}
	s := w.service
	releases := s.protocolRegistry().Releases(binding.ProviderID)
	if slices.ContainsFunc(releases, func(release protocol.ProviderRelease) bool {
		return release.SHA256 == binding.Digest
	}) {
		return false, nil
	}
	const stage = "等待原发行包回查"
	if task.Stage != stage {
		var loaded []string
		for _, release := range releases {
			loaded = append(loaded, release.Version+"@"+release.SHA256)
		}
		log.Printf("provider poll deferred worker_id=%s task_id=%s protocol=%s required=%s@%s loaded=%v", s.workerID, task.ID, binding.ProviderID, binding.Version, binding.Digest, loaded)
	}
	// 释放租约让持有原包的 worker 接手，沿用上游任务 ID 和现有等待上限。
	return true, s.repo.DeferRunningTaskForProviderPoll(task.ID, task.LeaseOwner, stage, detachedProviderPollDelay)
}

func (s *Service) shouldDeferProviderTask(task model.Task, decryptedInput string, err error) bool {
	providerRequestID := strings.TrimSpace(task.ProviderRequestID)
	if providerRequestID == "" {
		return false
	}
	var input canvasGenerationInput
	if json.Unmarshal([]byte(decryptedInput), &input) != nil {
		return false
	}
	var channelErr providerChannelReadError
	if errors.As(err, &channelErr) && isTencentMPSVideoProtocol(input.Config.InterfaceType) {
		return !providerTaskWaitExpired(task, time.Now())
	}
	deferSignal := errors.Is(err, context.DeadlineExceeded)
	var pendingErr providerStatePendingError
	detachedPending := false
	if errors.As(err, &pendingErr) {
		deferSignal = strings.TrimSpace(pendingErr.TaskID) == providerRequestID
		detachedPending = pendingErr.Detached
		if deferSignal && isVideoTaskType(task.Type) && !detachedPending {
			deferSignal = !newAPIChannel2TaskSyncExpired(task, err, time.Now())
		}
	}
	if !deferSignal {
		return false
	}
	resolved, resolveErr := s.resolveProviderConfig(input.Config, &task)
	if resolveErr != nil {
		return false
	}
	adapter, installed := resolved.registry.Resolve(resolved.InterfaceType)
	if installed && adapter.Metadata().DetachedPolling {
		// 分离式回查只看总等待时长：上游候车/出片中按间隔回查，超过上限才交给失败处理。
		return !providerTaskWaitExpired(task, time.Now())
	}
	if detachedPending {
		return false
	}
	if isVideoTaskType(task.Type) || input.Mode == "video" {
		// 总等待时长与分离式回查共用上限，上游丢单时不会无限回查。
		canResume := installed && adapter.Metadata().Execution == "declarative" && adapter.Metadata().Poll != "" || !resolved.pinned && resolved.InterfaceType == string(model.ChannelInterfaceNewAPIChannel2)
		return canResume && !providerTaskWaitExpired(task, time.Now())
	}
	if input.Mode != "image" && !strings.HasPrefix(task.Type, "canvas_image") {
		return false
	}
	return installed && adapter.Metadata().Poll != "" || !resolved.pinned && isVolcengineJiMengProtocol(resolved.InterfaceType)
}

func providerTaskWaitExpired(task model.Task, now time.Time) bool {
	return task.StartedAt != nil && !now.Before(task.StartedAt.Add(detachedProviderTaskMaxAge))
}

func isVideoTaskType(taskType string) bool {
	return strings.HasPrefix(taskType, "canvas_video") || strings.HasPrefix(taskType, "video_")
}

// shouldDeferVideoProviderTask 保留给旧测试和内部调用方；新逻辑统一覆盖视频与异步图片。
func (s *Service) shouldDeferVideoProviderTask(task model.Task, decryptedInput string, err error) bool {
	return s.shouldDeferProviderTask(task, decryptedInput, err)
}

func newAPIChannel2TaskSyncExpired(task model.Task, err error, now time.Time) bool {
	var pendingErr providerStatePendingError
	if !errors.As(err, &pendingErr) || strings.TrimSpace(pendingErr.TaskID) == "" || strings.TrimSpace(pendingErr.TaskID) != strings.TrimSpace(task.ProviderRequestID) {
		return false
	}
	if task.StartedAt == nil {
		return true
	}
	return !now.Before(task.StartedAt.Add(newAPIChannel2TaskSyncMaxAge))
}

func taskTimeoutMessage(taskType string) string {
	if strings.HasPrefix(taskType, "canvas_video") || strings.HasPrefix(taskType, "video_") {
		return "视频生成等待超时，请稍后到任务中心查看或重试。"
	}
	if strings.HasPrefix(taskType, "canvas_image") {
		return "图片生成等待超时，请稍后重试。"
	}
	return "任务执行超时，请稍后重试。"
}
