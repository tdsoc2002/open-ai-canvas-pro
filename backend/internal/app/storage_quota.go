package app

import (
	"encoding/json"
	"errors"
	"strings"
	"time"

	"yingce/backend/internal/canvas"
	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func agentStorageCapacityError(err error) bool {
	var appErr *kernel.AppError
	return errors.As(err, &appErr) && appErr.Reason == kernel.ReasonAgentHistoryCapacityExceeded
}

func validateStructuredStorageQuotaWithPolicy(usage repository.UserStorageUsage, _ string, _ bool, deltaBytes int64, policy RuntimeResourcePolicy) error {
	return nil
}

func validateTaskStorageQuotaWithPolicy(usage repository.UserStorageUsage, incomingBytes int64, policy RuntimeResourcePolicy) error {
	return validateTaskDataGrowthQuotaWithPolicy(usage, incomingBytes, policy)
}

func validateTaskDataGrowthQuotaWithPolicy(usage repository.UserStorageUsage, incomingBytes int64, policy RuntimeResourcePolicy) error {
	return nil
}

func validateAPICallLogQuotaWithPolicy(usage repository.UserStorageUsage, incomingBytes int64, policy RuntimeResourcePolicy) error {
	return nil
}

func validateStructuredReplacementQuotaWithPolicy(usage repository.UserStorageUsage, kind string, _ int, bytes int64, policy RuntimeResourcePolicy) error {
	deltaBytes := bytes
	switch kind {
	case "asset":
		deltaBytes -= usage.AssetBytes
	case "canvas":
		deltaBytes -= usage.CanvasBytes
	}
	return validateStructuredStorageQuotaWithPolicy(usage, kind, false, deltaBytes, policy)
}

func (s *Service) createTaskWithinStorageQuota(task *model.Task, billingOrder *model.BillingOrder, policy RuntimePolicySetting, canvasMutations ...*TaskCanvasMutation) error {
	submission := canvasSubmissionFromInput(task.InputJSON)
	s.storageMu.Lock()
	err := func() error {
		defer s.storageMu.Unlock()
		if submission.ServerDelivery {
			return s.repo.Transaction(func(tx *repository.Repository) error {
				if err := s.bindCanvasSubmission(tx, task, submission, policy, canvasMutations...); err != nil {
					return err
				}
				return createTaskWithStorageQuotaRepository(tx, task, billingOrder, policy)
			})
		}
		return createTaskWithStorageQuotaRepository(s.repo, task, billingOrder, policy)
	}()
	if err == nil {
		s.wakeTaskDispatcher()
	}
	return err
}

func createTaskWithStorageQuotaRepository(repo *repository.Repository, task *model.Task, billingOrder *model.BillingOrder, policy RuntimePolicySetting) error {
	usage, err := repo.UserStorageUsage(task.UserID)
	if err != nil {
		return err
	}
	incomingBytes := int64(len([]byte(task.Prompt)) + len([]byte(task.InputJSON)) + len([]byte(task.Error)))
	if err := validateTaskStorageQuotaWithPolicy(usage, incomingBytes, policy.Resource); err != nil {
		return err
	}
	if billingOrder != nil {
		if billingOrder.CanvasTarget != nil {
			err = repo.Transaction(func(tx *repository.Repository) error {
				if err := recordCanvasTarget(tx, task, billingOrder); err != nil {
					return err
				}
				return tx.CreateTaskWithCreditReservation(task, billingOrder, policy.Task.ActiveTaskLimit, policy.Task.AgentMaxRunsPerUser)
			})
		} else {
			err = repo.CreateTaskWithCreditReservation(task, billingOrder, policy.Task.ActiveTaskLimit, policy.Task.AgentMaxRunsPerUser)
		}
		if errors.Is(err, repository.ErrDramaBudget) {
			return dramaBudgetError()
		}
		return err
	}
	return repo.CreateTaskWithActiveLimit(task, policy.Task.ActiveTaskLimit, policy.Task.AgentMaxRunsPerUser)
}

// 任务完成会同时扩张任务历史和画布操作数据，必须在同一临界区核算并原子写入。
func (s *Service) saveTaskCompletionWithinStorageQuota(task *model.Task, resultJSON []byte, opsJSON []byte, hasCanvasOps bool) error {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return err
	}
	s.storageMu.Lock()
	defer s.storageMu.Unlock()

	usage, err := s.repo.UserStorageUsage(task.UserID)
	if err != nil {
		return err
	}
	var register func(*repository.Repository) error
	if _, team := model.TeamIDFromContentKey(task.UserID); task.Type == "canvas_text" && (team || isCanvasGeneration(*task) && canvasSubmissionFromInput(task.InputJSON).ServerDelivery) {
		asset, encoded, err := s.workspaceTextResultAsset(task, resultJSON)
		if err != nil {
			return err
		}
		if err := validateStructuredStorageQuotaWithPolicy(usage, "asset", true, int64(len(asset.PayloadJSON)), policy.Resource); err != nil {
			return err
		}
		register = func(repo *repository.Repository) error { return repo.UpsertAsset(&asset) }
		resultJSON = encoded
	}
	completedInputJSON := projectTaskInputJSON(task.InputJSON, task.Type == "canvas_video")
	taskDelta := int64(len(resultJSON) + len(completedInputJSON) - len(task.ResultJSON) - len(task.InputJSON))

	results := make([]model.Result, 0, 2)
	structuredDelta := int64(0)
	if hasCanvasOps {
		results = append(results, model.Result{ID: newID(), UserID: task.UserID, TaskID: task.ID, Kind: "canvas_ops", Payload: string(opsJSON)})
	}
	for index := range results {
		taskDelta += int64(len(results[index].URL) + len(results[index].Payload))
	}
	if err := validateTaskDataGrowthQuotaWithPolicy(usage, taskDelta, policy.Resource); err != nil {
		return err
	}
	if err := validateStructuredStorageQuotaWithPolicy(usage, "canvas", false, structuredDelta, policy.Resource); err != nil {
		return err
	}

	expectedStatus := task.Status
	completed := *task
	completed.Status = model.TaskStatusSucceeded
	completed.Stage = "任务完成"
	completed.Progress = 100
	completed.ResultJSON = string(resultJSON)
	completed.InputJSON = completedInputJSON
	completed.CompletedAt = ptr(time.Now())
	delivery := newCanvasTaskDelivery(completed)
	submission := canvasSubmissionFromInput(completed.InputJSON)
	if isCanvasGeneration(completed) && submission.ServerDelivery && delivery == nil {
		return errors.New("画布生成任务缺少可交付的归档原件")
	}
	// 编辑器按已绑定的任务读取原件合成。入队直接回写只会形成永远无法消除的 editor_required 告警。
	if submission.needsComposition() {
		delivery = nil
	}
	// 直接转存的结果可能没有恢复检查点，人工找回的视频也可能已换成新资源。
	// 此时只按本次正式输出登记，不能把失效的旧检查点登记成已交付文件。
	var directItems []mediaCheckpointItem
	if (isCanvasMediaResult(completed) && task.MediaRecoveryJSON == "") || (expectedStatus == model.TaskStatusFailed && task.Type == "canvas_video") {
		outputs, total := archivedTaskOutputsWithCount(completed)
		if len(outputs) != total || (total == 0 && expectedStatus == model.TaskStatusFailed) {
			return errors.New("生成作品缺少已保存的原始资源")
		}
		directItems = make([]mediaCheckpointItem, total)
		for _, output := range outputs {
			directItems[output.OutputIndex].ResourceID = output.ResourceID
		}
	}
	visualImage := strings.Contains(task.InputJSON, "project_asset_image")
	if register == nil && (task.MediaRecoveryJSON != "" || visualImage || len(directItems) > 0) {
		completed.MediaStage = "completed"
		register = func(repo *repository.Repository) error {
			writer := &Service{repo: repo, dataDir: s.dataDir}
			if visualImage {
				var result map[string]interface{}
				if err := json.Unmarshal(resultJSON, &result); err != nil {
					return err
				}
				if _, err := writer.finalizeProjectAssetImageTask(*task, result); err != nil {
					return err
				}
				encoded, err := json.Marshal(result)
				if err != nil {
					return err
				}
				if err := validateTaskDataGrowthQuotaWithPolicy(usage, taskDelta+int64(len(encoded)-len(resultJSON)), policy.Resource); err != nil {
					return err
				}
				completed.ResultJSON = string(encoded)
			}
			if task.MediaRecoveryJSON != "" {
				if err := writer.RegisterTaskOutputFromTask(completed); err != nil {
					return err
				}
			}
			if len(directItems) > 0 {
				if err := writer.registerMediaItems(completed, strings.TrimPrefix(completed.Type, "canvas_"), directItems); err != nil {
					return err
				}
			} else if task.MediaRecoveryJSON != "" {
				if err := writer.registerRecoveredMediaAssets(completed); err != nil {
					return err
				}
			}
			return nil
		}
	}
	// 文本与媒体共用完成事务。画布写回只登记意图，冲突不能触发模型重跑。
	if delivery != nil {
		saveOutput := register
		register = func(repo *repository.Repository) error {
			if saveOutput != nil {
				if err := saveOutput(repo); err != nil {
					return err
				}
			}
			return repo.QueueCanvasTaskDelivery(delivery)
		}
	}
	if err := s.repo.SaveTaskCompletionWithRegistration(&completed, expectedStatus, results, register); err != nil {
		return err
	}
	*task = completed
	if delivery != nil {
		select {
		case s.canvasDeliveryWake <- struct{}{}:
		default:
		}
	}
	return nil
}

func (s *Service) workspaceTextResultAsset(task *model.Task, resultJSON []byte) (model.Asset, []byte, error) {
	var result map[string]json.RawMessage
	if err := json.Unmarshal(resultJSON, &result); err != nil {
		return model.Asset{}, nil, err
	}
	var text string
	if err := json.Unmarshal(result["text"], &text); err != nil || strings.TrimSpace(text) == "" {
		return model.Asset{}, nil, errors.New("生成结果缺少文本")
	}
	actor, err := s.taskModelActor(task)
	if err != nil {
		return model.Asset{}, nil, err
	}
	assetID := generationMediaAssetID(task.ID, 0)
	now := time.Now().UTC()
	raw, err := json.Marshal(map[string]any{"id": assetID, "kind": "text", "title": generationMediaAssetTitle(*task, "text", 0, 1), "tags": []string{}, "coverUrl": "", "data": map[string]string{"content": text}, "metadata": map[string]string{"source": "generation-task", "taskId": task.ID}, "createdAt": now, "updatedAt": now})
	if err != nil {
		return model.Asset{}, nil, err
	}
	asset, err := canvas.AssetFromJSON(task.UserID, raw)
	if err != nil {
		return model.Asset{}, nil, err
	}
	asset.CreatedBy = actor
	result["assetId"], err = json.Marshal(assetID)
	if err != nil {
		return model.Asset{}, nil, err
	}
	encoded, err := json.Marshal(result)
	return asset, encoded, err
}
