package app

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"

	"gorm.io/gorm"

	"yingce/backend/internal/kernel"
	"yingce/backend/internal/model"
)

type CanvasUploadRecoveryTarget struct {
	NodeID   string `json:"nodeId"`
	UploadID string `json:"uploadId,omitempty"`
	NodeType string `json:"nodeType"`
}

type CanvasUploadRecoveryResult struct {
	NodeID   string          `json:"nodeId"`
	State    string          `json:"state"`
	Resource *model.Resource `json:"resource,omitempty"`
	AssetID  string          `json:"assetId,omitempty"`
}

type canvasUploadAsset struct {
	id       string
	fileName string
	resource string
}

type legacyCanvasUpload struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Metadata struct {
		FileUpload       string `json:"fileUpload"`
		FileUploadID     string `json:"fileUploadId"`
		OriginalFileName string `json:"originalFileName"`
		StorageKey       string `json:"storageKey"`
		Bytes            int64  `json:"bytes"`
	} `json:"metadata"`
}

var canvasUploadIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{21}$`)

func (s *Service) RecoverCanvasUploads(owner, canvasID string, targets []CanvasUploadRecoveryTarget) ([]CanvasUploadRecoveryResult, error) {
	if len(targets) == 0 || len(targets) > 100 {
		return nil, kernel.BadAuthRequest("每次可检查 1 到 100 个上传节点")
	}
	nodeIDs := make([]string, 0, len(targets))
	var needsLegacy bool
	for _, target := range targets {
		if strings.TrimSpace(target.NodeID) == "" || len(target.NodeID) > 160 || canvasUploadResourceKind(target.NodeType) == "" || (target.UploadID != "" && !canvasUploadIDPattern.MatchString(target.UploadID)) {
			return nil, kernel.BadAuthRequest("上传节点或上传标识无效")
		}
		nodeIDs = append(nodeIDs, target.NodeID)
		needsLegacy = needsLegacy || target.UploadID == ""
	}
	legacy := make(map[string]legacyCanvasUpload)
	if needsLegacy {
		project, err := s.repo.CanvasProjectForUser(owner, canvasID)
		if err == nil {
			var document struct {
				Nodes []legacyCanvasUpload `json:"nodes"`
			}
			if err := json.Unmarshal([]byte(project.PayloadJSON), &document); err != nil {
				return nil, err
			}
			for _, node := range document.Nodes {
				legacy[node.ID] = node
			}
		} else if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
	}
	assets, err := s.repo.CanvasUploadAssets(owner, canvasID, nodeIDs)
	if err != nil {
		return nil, err
	}
	assetsByNode := make(map[string][]canvasUploadAsset)
	for _, asset := range assets {
		var payload struct {
			Metadata struct {
				NodeID           string `json:"nodeId"`
				OriginalFileName string `json:"originalFileName"`
				ResourceKey      string `json:"resourceKey"`
			} `json:"metadata"`
		}
		if err := json.Unmarshal([]byte(asset.PayloadJSON), &payload); err != nil || !strings.HasPrefix(payload.Metadata.ResourceKey, "resource:") {
			continue
		}
		m := payload.Metadata
		assetsByNode[m.NodeID] = append(assetsByNode[m.NodeID], canvasUploadAsset{id: asset.ID, fileName: m.OriginalFileName, resource: strings.TrimPrefix(m.ResourceKey, "resource:")})
	}

	results := make([]CanvasUploadRecoveryResult, 0, len(targets))
	for _, target := range targets {
		kind := canvasUploadResourceKind(target.NodeType)
		candidates := assetsByNode[target.NodeID]
		if target.UploadID == "" {
			result, err := s.recoverLegacyCanvasUpload(owner, target, legacy[target.NodeID], candidates)
			if err != nil {
				return nil, err
			}
			if result != nil {
				results = append(results, *result)
			}
			continue
		}
		identity := strings.Join([]string{kind, "canvas-upload", canvasID, target.NodeID, target.UploadID}, ":")
		resource, err := s.resourceForUploadKey(owner, normalizedResourceUploadKey([]string{identity}))
		if err != nil {
			return nil, err
		}
		if resource == nil || resource.Kind != kind {
			continue
		}
		if resource.Status == model.ResourceStatusPending {
			results = append(results, CanvasUploadRecoveryResult{NodeID: target.NodeID, State: "pending"})
			continue
		}
		if resource.Status != model.ResourceStatusReady {
			continue
		}
		result := CanvasUploadRecoveryResult{NodeID: target.NodeID, State: "ready", Resource: resource}
		for _, asset := range candidates {
			if asset.resource == resource.ID && (result.AssetID == "" || asset.id < result.AssetID) {
				result.AssetID = asset.id
			}
		}
		results = append(results, result)
	}
	return results, nil
}

func canvasUploadResourceKind(nodeType string) string {
	switch nodeType {
	case "image", "video", "audio":
		return nodeType
	case "text":
		return "file"
	default:
		return ""
	}
}

func (s *Service) recoverLegacyCanvasUpload(owner string, target CanvasUploadRecoveryTarget, node legacyCanvasUpload, assets []canvasUploadAsset) (*CanvasUploadRecoveryResult, error) {
	m := node.Metadata
	if node.Type != target.NodeType || m.FileUpload == "" || m.FileUploadID != "" || m.StorageKey != "" || m.OriginalFileName == "" || m.Bytes <= 0 {
		return nil, nil
	}
	var matched *CanvasUploadRecoveryResult
	for _, asset := range assets {
		if asset.fileName != m.OriginalFileName {
			continue
		}
		resource, err := s.repo.ResourceForUser(owner, asset.resource)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if resource.Status != model.ResourceStatusReady || resource.Kind != canvasUploadResourceKind(target.NodeType) || resource.Size != m.Bytes {
			continue
		}
		if matched != nil && matched.Resource.ID != resource.ID {
			return nil, nil
		}
		if matched == nil || asset.id < matched.AssetID {
			matched = &CanvasUploadRecoveryResult{NodeID: target.NodeID, State: "ready", Resource: resource, AssetID: asset.id}
		}
	}
	return matched, nil
}
