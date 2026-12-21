package app

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"time"

	"yingce/backend/internal/model"
)

// 与前端 buildGenerationTaskNodeResults 使用相同的子节点标识，一次提交整组。
func deliveryChildID(nodeID, taskID string, index int) string {
	return fmt.Sprintf("%s:task:%s:image:%d", nodeID, taskID, index)
}

func deliverySiblingID(kind, taskID string, index int) string {
	return fmt.Sprintf("generated-%s:%s:%d", kind, taskID, index)
}

type deliveryNode struct {
	ID       string             `json:"id"`
	Type     string             `json:"type"`
	Title    string             `json:"title"`
	Position map[string]float64 `json:"position"`
	Width    float64            `json:"width"`
	Height   float64            `json:"height"`
	Metadata map[string]any     `json:"metadata"`
}

func deliveryNodes(payload string) (map[string]deliveryNode, error) {
	var doc struct {
		Nodes []deliveryNode `json:"nodes"`
	}
	if err := json.Unmarshal([]byte(payload), &doc); err != nil {
		return nil, err
	}
	nodes := make(map[string]deliveryNode, len(doc.Nodes))
	for _, node := range doc.Nodes {
		if _, exists := nodes[node.ID]; exists {
			return nil, fmt.Errorf("画布节点 ID 重复")
		}
		nodes[node.ID] = node
	}
	return nodes, nil
}

func deliveryMatches(nodes map[string]deliveryNode, nodeID, taskID string, outputs []canvasDeliveryOutput) bool {
	matches := func(node deliveryNode, output canvasDeliveryOutput) bool {
		m := node.Metadata
		if output.text != "" {
			return node.Type == "text" && m["taskId"] == taskID && m["status"] == "success" && m["assetId"] == output.assetID && m["content"] == output.text
		}
		return node.Type == output.resource.Kind && m["taskId"] == taskID && m["status"] == "success" &&
			m["assetId"] == output.assetID && m["storageKey"] == "resource:"+output.resource.ID
	}
	if len(outputs) == 1 {
		return matches(nodes[nodeID], outputs[0])
	}
	if outputs[0].resource.Kind == "video" || outputs[0].resource.Kind == "audio" {
		if !matches(nodes[nodeID], outputs[0]) {
			return false
		}
		for i := 1; i < len(outputs); i++ {
			if !matches(nodes[deliverySiblingID(outputs[i].resource.Kind, taskID, i)], outputs[i]) {
				return false
			}
		}
		return true
	}
	root := nodes[nodeID]
	children, _ := root.Metadata["batchChildIds"].([]any)
	if root.Metadata["isBatchRoot"] != true || len(children) != len(outputs) {
		return false
	}
	primary := false
	for i, output := range outputs {
		id := deliveryChildID(nodeID, taskID, i)
		child := nodes[id]
		if !slices.Contains(children, any(id)) || child.Metadata["batchRootId"] != nodeID || !matches(child, output) {
			return false
		}
		if root.Metadata["primaryImageId"] == id && matches(root, output) {
			primary = true
		}
	}
	return primary
}

func canvasDeliveryConfirmed(payload, nodeID string, task model.Task, outputs []canvasDeliveryOutput) bool {
	nodes, err := deliveryNodes(payload)
	return err == nil && deliveryMatches(nodes, nodeID, task.ID, outputs)
}

func deliveryNeedsEditor(m map[string]any, submission canvasSubmission) bool {
	fields := []string{"imageLayer", "imageLayerGroup", "layerDecomposition", "imageLayerWorkflow", "experimentalLayerPlan", "layerExtraction", "emotionEdit"}
	if submission.VideoDraft {
		if m["videoDraftStage"] != "draft_generating" {
			return true
		}
	} else if submission.VideoDraftSource != "" {
		if m["videoDraftStage"] != "final_generating" || m["videoDraftSourceTaskId"] != submission.VideoDraftSource {
			return true
		}
	} else {
		fields = append(fields, "videoDraftStage")
	}
	if !submission.ServerDelivery {
		fields = append(fields, "versionOfNodeId", "batchSourceNodeId", "batchRowId", "agentGenerationContinuation")
	}
	for _, field := range fields {
		if m[field] != nil && m[field] != "" && m[field] != false {
			return true
		}
	}
	return false
}

func deliveryBatchContains(root deliveryNode, childID string) bool {
	ids, _ := root.Metadata["batchChildIds"].([]any)
	return root.Type == "image" && root.Metadata["isBatchRoot"] == true && slices.Contains(ids, any(childID)) && !deliveryNeedsEditor(root.Metadata, canvasSubmission{ServerDelivery: true})
}

func canvasDeliveryOperations(project model.CanvasProject, nodeID string, task model.Task, outputs []canvasDeliveryOutput) ([]CanvasOperation, string, error) {
	nodes, err := deliveryNodes(project.PayloadJSON)
	if err != nil {
		return nil, "canvas_invalid", err
	}
	if deliveryMatches(nodes, nodeID, task.ID, outputs) {
		return nil, "", nil
	}
	node, exists := nodes[nodeID]
	m := node.Metadata
	submission := canvasSubmissionFromInput(task.InputJSON)
	if submission.ServerDelivery && (!exists || m["taskClientOperationId"] != submission.OperationID || m["taskId"] != task.ID) {
		// 接单时已原子绑定，之后缺少节点意味着被移除或换代，不能重新创建。
		return nil, "binding_changed", nil
	}
	if !exists || m["taskId"] == nil || m["taskId"] == "" {
		return nil, "binding_pending", nil
	}
	if m["taskId"] != task.ID || node.Type != submission.nodeType(task.Type) {
		return nil, "binding_changed", nil
	}
	interrupted := m["status"] == "error" && (submission.ServerDelivery || m["resourceReloadAvailable"] == true || m["taskStatus"] == "running" || m["taskStatus"] == "queued")
	if (m["taskStage"] == "submission_unknown" && !submission.ServerDelivery) || (m["status"] != "loading" && !interrupted) {
		return nil, "node_changed", nil
	}
	// 图层、表格和批次编辑需要编辑器的合成协议，不得用上游单个文件覆盖。
	if submission.needsComposition() || deliveryNeedsEditor(m, submission) || m["isBatchRoot"] == true || m["batchChildIds"] != nil {
		return nil, "editor_required", nil
	}
	// 多选图片会逐个子节点提交。父节点是编辑器投影，保留用户已选择的主图。
	rootID, _ := m["batchRootId"].(string)
	if rootID != "" {
		if len(outputs) != 1 || node.Type != "image" || !deliveryBatchContains(nodes[rootID], nodeID) {
			return nil, "editor_required", nil
		}
	}
	// 原位生成的旧文件应已由编辑器收入版本历史，未登记的旧内容留给用户选择。
	if !deliveryPreviousVersionSafe(m) {
		return nil, "prior_media", nil
	}
	next := deliveryMetadata(node, task, outputs[0], len(outputs))
	var ops []CanvasOperation
	if len(outputs) == 1 {
		if rootID == "" && node.Type != "text" {
			recordDeliveryVersion(next, task, submission.RequestedSize)
		} else if rootID != "" && submission.ServerDelivery {
			root := nodes[rootID]
			patch, err := deliveryMetadataPatch(root, deliveredBatchRoot(nodes, root, nodeID, next))
			if err != nil {
				return nil, "canvas_invalid", err
			}
			ops = append(ops, patch)
		}
	} else {
		if node.Type == "video" || node.Type == "audio" {
			// 音视频首个结果落原节点，其余各自占用独立节点。
			recordDeliveryVersion(next, task, submission.RequestedSize)
			for i := 1; i < len(outputs); i++ {
				sibling := node
				sibling.ID = deliverySiblingID(node.Type, task.ID, i)
				if _, exists := nodes[sibling.ID]; exists {
					return nil, "batch_changed", nil
				}
				sibling.Title = fmt.Sprintf("%s · %d", node.Title, i+1)
				sibling.Position = map[string]float64{"x": node.Position["x"] + float64(i)*(node.Width+36), "y": node.Position["y"]}
				sibling.Metadata = deliveryMetadata(sibling, task, outputs[i], 1)
				for _, key := range []string{"mediaVersions", "currentMediaVersionId", "versionOfNodeId", "versionLabel", "versionPrimary", "batchRowId", "batchSourceNodeId"} {
					delete(sibling.Metadata, key)
				}
				recordDeliveryVersion(sibling.Metadata, task, submission.RequestedSize)
				raw, err := json.Marshal(sibling)
				if err != nil {
					return nil, "batch_invalid", err
				}
				ops = append(ops, CanvasOperation{Type: "create_node", Node: raw})
			}
		} else {
			ids := make([]string, len(outputs))
			for i, output := range outputs {
				id := deliveryChildID(nodeID, task.ID, i)
				if _, occupied := nodes[id]; occupied || len(id) > 160 {
					return nil, "batch_changed", nil
				}
				ids[i] = id
				child := node
				child.ID, child.Title = id, fmt.Sprintf("%s · %d", node.Title, i+1)
				child.Position = map[string]float64{
					"x": node.Position["x"] + node.Width + 120 + float64(i%2)*(node.Width+36),
					"y": node.Position["y"] + float64(i/2)*(node.Height+36),
				}
				child.Metadata = deliveryMetadata(node, task, output, 1)
				child.Metadata["batchRootId"] = nodeID
				delete(child.Metadata, "mediaVersions")
				delete(child.Metadata, "currentMediaVersionId")
				raw, err := json.Marshal(child)
				if err != nil {
					return nil, "batch_invalid", err
				}
				ops = append(ops, CanvasOperation{Type: "create_node", Node: raw})
			}
			next["isBatchRoot"], next["batchChildIds"], next["primaryImageId"] = true, ids, ids[0]
			next["imageBatchExpanded"] = false
		}
	}
	patch, err := deliveryMetadataPatch(node, next)
	if err != nil {
		return nil, "canvas_invalid", err
	}
	taskID, _ := json.Marshal(task.ID)
	patch.Before["metadata.taskId"] = taskID
	return append(ops, patch), "", nil
}

// 与编辑器 reconcileImageBatchRoot 一样，保留有结果的用户主图，只在尚无主图时选择成功子图。
func deliveredBatchRoot(nodes map[string]deliveryNode, root deliveryNode, childID string, child map[string]any) map[string]any {
	next := maps.Clone(root.Metadata)
	ids, _ := next["batchChildIds"].([]any)
	var primary map[string]any
	var primaryID string
	failed := 0
	for _, raw := range ids {
		id, _ := raw.(string)
		node := nodes[id]
		if node.Type != "image" || node.Metadata["batchRootId"] != root.ID {
			continue
		}
		m := node.Metadata
		if id == childID {
			m = child
		}
		if m["status"] == "error" {
			failed++
		}
		key, _ := m["storageKey"].(string)
		url, _ := m["content"].(string)
		if (key != "" || url != "") && (primary == nil || next["primaryImageId"] == id) {
			primaryID, primary = id, m
		}
	}
	for _, key := range []string{"content", "storageKey", "assetId", "mimeType", "bytes", "naturalWidth", "naturalHeight", "producedModel"} {
		delete(next, key)
		if primary[key] != nil {
			next[key] = primary[key]
		}
	}
	delete(next, "errorDetails")
	delete(next, "generationErrorCode")
	delete(next, "failedPromptFingerprint")
	next["primaryImageId"], next["batchFailedCount"], next["status"] = primaryID, failed, "success"
	return next
}

// 完整 metadata 基线保护原位生成的旧文件、历史和同时发生的编辑。位置、标题等节点属性不写入。
func deliveryMetadataPatch(node deliveryNode, next map[string]any) (CanvasOperation, error) {
	before, err := json.Marshal(node.Metadata)
	if err != nil {
		return CanvasOperation{}, err
	}
	after, err := json.Marshal(next)
	if err != nil {
		return CanvasOperation{}, err
	}
	nodeType, _ := json.Marshal(node.Type)
	return CanvasOperation{
		Type: "patch_node", ID: node.ID,
		Before: map[string]json.RawMessage{"type": nodeType, "metadata": before},
		Patch:  map[string]json.RawMessage{"metadata": after},
	}, nil
}

func deliveryPreviousVersionSafe(m map[string]any) bool {
	key, _ := m["storageKey"].(string)
	if key == "" {
		return m["content"] == nil || m["content"] == ""
	}
	versions, _ := m["mediaVersions"].([]any)
	for _, item := range versions {
		version, _ := item.(map[string]any)
		media, _ := version["media"].(map[string]any)
		if id, ok := version["id"].(string); ok && id != "" && media["storageKey"] == key && id == m["currentMediaVersionId"] {
			return true
		}
	}
	return false
}

func deliveryMetadata(node deliveryNode, task model.Task, output canvasDeliveryOutput, count int) map[string]any {
	m := maps.Clone(node.Metadata)
	for _, field := range []string{"errorDetails", "resourceReloadAvailable", "generationErrorCode", "failedPromptFingerprint", "taskErrorCode", "taskUpdatedAt", "taskCanRecoverMedia", "previewContent", "videoPreview", "imageRotation", "durationMs", "hasAudio", "assetVersionId", "naturalWidth", "naturalHeight"} {
		delete(m, field)
	}
	r := output.resource
	m["assetId"] = output.assetID
	if output.text != "" {
		m["content"] = output.text
		delete(m, "richText")
	} else {
		m["content"], m["storageKey"] = workspaceResourceFileURL(task.UserID, r.ID), "resource:"+r.ID
		m["mimeType"], m["bytes"] = r.MimeType, r.Size
	}
	if r.Kind == "audio" {
		delete(m, "waveform")
		delete(m, "waveformVersion")
		if len(output.waveform) > 0 {
			m["waveform"], m["waveformVersion"] = output.waveform, 2
		}
	}
	if output.preview != nil {
		m["videoPreview"] = output.preview
	}
	if r.Width > 0 && r.Height > 0 {
		m["naturalWidth"], m["naturalHeight"] = r.Width, r.Height
	}
	if r.DurationMs > 0 {
		m["durationMs"] = r.DurationMs
	}
	if r.Kind == "image" {
		m["generationOutputCount"] = count
	}
	if candidate, ok := m["producedModelCandidate"].(string); ok && candidate != "" {
		m["producedModel"] = candidate
	} else {
		delete(m, "producedModel")
	}
	delete(m, "producedModelCandidate")
	m["status"], m["taskStatus"], m["taskProgress"] = "success", "succeeded", 100
	if signature, ok := m["batchInputSignature"].(string); ok && signature != "" {
		m["batchResultInputSignature"] = signature
	}
	m["taskCompletedAt"], m["taskStage"], m["taskMediaStage"] = task.CompletedAt.UTC().Format(time.RFC3339Nano), task.Stage, task.MediaStage
	if m["videoDraftStage"] == "draft_generating" {
		m["videoDraftStage"], m["videoDraftResolution"] = "draft_ready", m["vquality"]
		if task.ProviderRequestID != "" {
			m["videoDraftSourceTaskId"] = task.ID
		} else {
			delete(m, "videoDraftSourceTaskId")
			m["taskStage"] = "样片已完成，缺少成片所需的上游任务 ID"
		}
	} else if m["videoDraftStage"] == "final_generating" {
		m["videoDraftStage"] = "final_ready"
		delete(m, "videoDraftSourceTaskId")
		delete(m, "videoDraftResolution")
		delete(m, "videoDraftError")
	}
	if task.StartedAt != nil {
		m["taskStartedAt"] = task.StartedAt.UTC().Format(time.RFC3339Nano)
		m["taskDurationMs"] = max(int64(0), task.CompletedAt.Sub(*task.StartedAt).Milliseconds())
	}
	key := "attach-node:" + task.ID + ":" + node.ID + ":0"
	keys, _ := m["generationEffectKeys"].([]any)
	if !slices.Contains(keys, any(key)) {
		m["generationEffectKeys"] = append(slices.Clone(keys), key)
	}
	return m
}

func recordDeliveryVersion(m map[string]any, task model.Task, requestedSize string) {
	versions, _ := m["mediaVersions"].([]any)
	var number float64
	for _, raw := range versions {
		v, _ := raw.(map[string]any)
		media, _ := v["media"].(map[string]any)
		if media["storageKey"] == m["storageKey"] {
			m["currentMediaVersionId"] = v["id"]
			return
		}
		n, _ := v["number"].(float64)
		number = max(number, n)
	}
	selectFields := func(fields ...string) map[string]any {
		values := make(map[string]any)
		for _, key := range fields {
			if m[key] != nil {
				values[key] = m[key]
			}
		}
		return values
	}
	id := "generated-" + task.ID
	generation := selectFields("prompt", "model", "producedModel", "size", "quality", "seconds", "references", "taskId", "taskDurationMs")
	// 用户在等待期间可能改了下一次的尺寸，版本记录必须取本次接单的配置。
	if task.Type == "canvas_image" {
		if requestedSize == "" {
			delete(generation, "size")
		} else {
			generation["size"] = requestedSize
		}
	}
	version := map[string]any{
		"id": id, "number": number + 1, "createdAt": m["taskCompletedAt"], "source": "generate",
		"media":      selectFields("content", "storageKey", "assetId", "mimeType", "bytes", "naturalWidth", "naturalHeight", "durationMs", "videoPreview", "waveform", "waveformVersion"),
		"generation": generation,
	}
	// 与编辑器 MEDIA_VERSION_LIMIT 一致。
	versions = append(slices.Clone(versions), version)
	m["mediaVersions"] = versions[max(0, len(versions)-30):]
	m["currentMediaVersionId"] = id
}
