package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"gorm.io/gorm"
	"yingce/backend/internal/canvas"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type canvasSubmission struct {
	NodeID             string `json:"nodeId"`
	OperationID        string `json:"clientOperationId"`
	ServerDelivery     bool   `json:"serverDelivery"`
	Source             string `json:"source"`
	LayerDecomposition bool   `json:"layerDecomposition"`
	Edit               string `json:"edit"`
	VideoDraft         bool   `json:"videoDraft"`
	VideoDraftSource   string `json:"videoDraftSourceTaskId"`
	RequestedSize      string `json:"-"`
}

func canvasSubmissionFromInput(raw string) canvasSubmission {
	type imageParameters struct {
		Size any `json:"size"`
	}
	var input struct {
		Metadata             canvasSubmission `json:"metadata"`
		Config               *imageParameters `json:"config"`
		GenerationParameters imageParameters  `json:"generationParameters"`
	}
	if json.Unmarshal([]byte(raw), &input) != nil {
		return canvasSubmission{}
	}
	// 交付发生在任务完成之后，此时渠道配置已压缩为公开生成参数。
	parameters := input.GenerationParameters
	if input.Config != nil {
		parameters = *input.Config
	}
	input.Metadata.RequestedSize, _ = parameters.Size.(string)
	return input.Metadata
}

func (m canvasSubmission) needsComposition() bool {
	return m.LayerDecomposition || m.Edit == "emotion" || m.Edit == "layer-extraction" || m.Edit == "layer-background-removal" || m.Edit == "layer-decomposition" || m.Edit == "list"
}

func (m canvasSubmission) nodeType(taskType string) string {
	if m.Edit == "list" {
		return "batch-table"
	}
	return strings.TrimPrefix(taskType, "canvas_")
}

func (m canvasSubmission) canDeliver(taskType string) bool {
	if strings.TrimSpace(m.NodeID) == "" || len(m.NodeID) > 160 {
		return false
	}
	if (m.VideoDraft || m.VideoDraftSource != "") && (m.Edit != "" || m.LayerDecomposition) {
		return false
	}
	if m.VideoDraft {
		return m.ServerDelivery && taskType == "canvas_video" && m.VideoDraftSource == ""
	}
	if m.VideoDraftSource != "" {
		return m.ServerDelivery && taskType == "canvas_video" && (m.Source == "" || m.Source == "canvas_video")
	}
	if m.Edit != "" || m.LayerDecomposition {
		switch m.Edit {
		case "list":
			return m.ServerDelivery && taskType == "canvas_text"
		case "mask", "region", "annotation", "text", "angle", "emotion", "layer-extraction", "layer-background-removal", "layer-decomposition":
			return m.ServerDelivery && taskType == "canvas_image"
		}
		return false
	}
	if !m.ServerDelivery && (taskType == "canvas_text" || taskType == "canvas_audio") {
		return false
	}
	return m.Source == "" || m.Source == "canvas" || m.Source == "canvas-generation"
}

// 个人任务用账号和操作 ID 定位同一次请求。团队沿用成员维度的幂等键及报价校验。
func (s *Service) canvasSubmissionIdentity(userID string, req CreateTaskRequest) (string, string, *model.Task, error) {
	metadata, _ := req.Input["metadata"].(map[string]any)
	if req.creationPrepare != nil || req.admission != nil || metadata["serverDelivery"] != true {
		return "", "", nil, nil
	}
	operationID, _ := metadata["clientOperationId"].(string)
	if strings.TrimSpace(operationID) == "" || len(operationID) > 160 {
		return "", "", nil, BadAuthRequest("缺少有效的画布生成操作标识")
	}
	identity := sha256.Sum256([]byte("canvas\x00" + userID + "\x00" + operationID))
	id := hex.EncodeToString(identity[:16])
	reqCopy := req
	reqCopy.Canvas = nil
	raw, err := json.Marshal(reqCopy)
	if err != nil {
		return "", "", nil, err
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	saved, err := s.repo.TaskForUser(userID, id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return id, digest, nil, nil
	}
	if err != nil {
		return "", "", nil, err
	}
	if saved.SubmissionHash != digest {
		return "", "", nil, BadAuthRequest("同一提交标识不能修改生成参数")
	}
	result, err := s.Task(userID, id)
	return id, digest, result, err
}

// 调用方已持有 storageMu 和接单事务。写入节点、创建任务、预扣积分一起提交或回滚。
func (s *Service) bindCanvasSubmission(tx *repository.Repository, task *model.Task, m canvasSubmission, policy RuntimePolicySetting, canvasMutations ...*TaskCanvasMutation) error {
	if !isCanvasGeneration(*task) || !m.canDeliver(task.Type) || strings.TrimSpace(m.OperationID) == "" || len(m.OperationID) > 160 {
		return BadAuthRequest("画布生成目标或操作标识无效")
	}
	var mutation *TaskCanvasMutation
	if len(canvasMutations) > 0 {
		mutation = canvasMutations[0]
	}
	if err := tx.LockCanvasMutation(task.UserID, task.ProjectID); err != nil {
		return err
	}
	project, err := tx.CanvasProjectForUser(task.UserID, task.ProjectID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		project = nil
	} else if err != nil {
		return err
	}
	if project == nil && (mutation == nil || len(mutation.Operations) == 0 || mutation.Operations[0].Type != "create_canvas") {
		return NotFound("画布不存在或已删除")
	}
	if mutation != nil && len(mutation.Operations) > 0 {
		filteredOps, err := filterTaskCanvasOperations(project, m, mutation.Operations)
		if err != nil {
			return err
		}
		if len(filteredOps) > 0 {
			if _, err := canvas.New(tx, canvasHost{svc: s, lockedPolicy: &policy}).ApplyUserCanvasOperations(task.UserID, task.ProjectID, CanvasOperationsRequest{
				MutationID:   firstNonEmpty(strings.TrimSpace(mutation.MutationID), "task-canvas:"+task.ID),
				BaseRevision: mutation.BaseRevision,
				Operations:   filteredOps,
				EditProofs:   mutation.EditProofs,
			}); err != nil {
				return err
			}
			project, err = tx.CanvasProjectForUser(task.UserID, task.ProjectID)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return NotFound("画布不存在或已删除")
			}
			if err != nil {
				return err
			}
		}
	}
	if project == nil {
		return NotFound("画布不存在或已删除")
	}
	if project.ProjectID != "" {
		parent, err := tx.ProjectForUser(task.UserID, project.ProjectID)
		if err != nil {
			return err
		}
		if parent.Status == model.ProjectStatusArchived {
			return BadAuthRequest("项目已归档，无法创建生成任务")
		}
		if err := s.ensureDramaCanvasBudget(parent.ID); err != nil {
			return err
		}
	}
	nodes, err := deliveryNodes(project.PayloadJSON)
	if err != nil {
		return err
	}
	node := nodes[m.NodeID]
	meta := node.Metadata
	if node.Type != m.nodeType(task.Type) || meta["serverDelivery"] != true || meta["taskClientOperationId"] != m.OperationID ||
		meta["status"] != "loading" || (meta["taskId"] != nil && meta["taskId"] != "") ||
		meta["isBatchRoot"] == true || meta["batchChildIds"] != nil || (!m.needsComposition() && (deliveryNeedsEditor(meta, m) || !deliveryPreviousVersionSafe(meta))) {
		return canvasSubmissionConflict("画布节点或生成操作已变化，请同步画布后重新提交")
	}
	if rootID, _ := meta["batchRootId"].(string); rootID != "" && !deliveryBatchContains(nodes[rootID], node.ID) {
		return canvasSubmissionConflict("画布批次已变化，请同步画布后重新提交")
	}
	before, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	taskID, err := json.Marshal(task.ID)
	if err != nil {
		return err
	}
	op := CanvasOperation{Type: "patch_node", ID: node.ID, Before: map[string]json.RawMessage{"metadata": before},
		Patch: map[string]json.RawMessage{"metadata.taskId": taskID}}
	summary, err := canvas.New(tx, canvasHost{svc: s, lockedPolicy: &policy}).ApplyUserCanvasOperations(task.UserID, task.ProjectID, CanvasOperationsRequest{
		MutationID: "bind:" + task.ID, BaseRevision: &project.Revision, Operations: []CanvasOperation{op},
	})
	if err != nil {
		return err
	}
	rev := summary.Revision
	task.CanvasRevision = &rev
	return nil
}

func canvasSubmissionConflict(message string) error {
	err := BadAuthRequest(message)
	err.Reason = "canvas_submission_changed"
	return err
}

func filterTaskCanvasOperations(project *model.CanvasProject, m canvasSubmission, ops []CanvasOperation) ([]CanvasOperation, error) {
	availableNodes := make(map[string]struct{})
	skipTargetNodeOp := false
	if project != nil {
		existingNodes, err := deliveryNodes(project.PayloadJSON)
		if err != nil {
			return nil, err
		}
		for id := range existingNodes {
			availableNodes[id] = struct{}{}
		}
		if target, exists := existingNodes[m.NodeID]; exists {
			meta := target.Metadata
			if meta["serverDelivery"] == true &&
				meta["taskClientOperationId"] == m.OperationID &&
				meta["status"] == "loading" &&
				(meta["taskId"] == nil || meta["taskId"] == "") {
				skipTargetNodeOp = true
			}
		}
	}
	for _, op := range ops {
		switch op.Type {
		case "create_canvas", "create_node", "patch_node", "create_connection":
		default:
			return nil, BadAuthRequest("画布生成任务包含不支持的画布操作类型")
		}
		if op.Type == "create_node" {
			nodeID := canvasOperationNodeID(op)
			if skipTargetNodeOp && nodeID == m.NodeID {
				continue
			}
			if nodeID != "" {
				availableNodes[nodeID] = struct{}{}
			}
		}
	}
	filtered := make([]CanvasOperation, 0, len(ops))
	for _, op := range ops {
		if project != nil && op.Type == "create_canvas" {
			continue
		}
		if skipTargetNodeOp && (op.Type == "create_node" || op.Type == "patch_node") && canvasOperationNodeID(op) == m.NodeID {
			continue
		}
		if op.Type == "create_connection" {
			var edge struct {
				FromNodeID string `json:"fromNodeId"`
				ToNodeID   string `json:"toNodeId"`
			}
			if err := json.Unmarshal(op.Connection, &edge); err == nil {
				fromID := strings.TrimSpace(edge.FromNodeID)
				toID := strings.TrimSpace(edge.ToNodeID)
				if fromID != "" && toID != "" {
					_, hasFrom := availableNodes[fromID]
					_, hasTo := availableNodes[toID]
					if !hasFrom || !hasTo {
						continue
					}
				}
			}
		}
		filtered = append(filtered, op)
	}
	return filtered, nil
}

func canvasOperationNodeID(op CanvasOperation) string {
	if op.Type == "create_node" && len(op.Node) > 0 {
		var node struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(op.Node, &node) == nil && strings.TrimSpace(node.ID) != "" {
			return strings.TrimSpace(node.ID)
		}
	}
	return strings.TrimSpace(op.ID)
}
