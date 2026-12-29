package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/protocol"
)

// 初次归档持久化刷新后的来源。补交和修复由逐项租约保管暂存文件，不覆盖整单检查点。
func (s *Service) downloadOriginalReference(ctx context.Context, task *model.Task, config providerConfig, cp *mediaCheckpoint, index int, persist bool, replacementBytes int64) (string, string, error) {
	item := &cp.Items[index]
	limit, err := s.mediaDownloadLimit(task.UserID, replacementBytes, 0)
	if err != nil {
		return "", "", err
	}
	refreshable := (cp.SourceTaskID != "" || cp.Manifest != nil) && !isTencentMPSProtocol(config.InterfaceType)
	if item.Reference.URL != "" {
		name, mime, err := s.downloadTaskMedia(ctx, config, item.Reference.URL, cp.Mode, limit)
		if err == nil || !refreshable || !(staleMediaAddress(err) || !persist && retryableOriginalDownload(err)) {
			return name, mime, err
		}
	}
	if !refreshable {
		return "", "", errProtocolResultNotReady
	}
	if err := s.refreshOriginalReference(ctx, task, config, cp, index); err != nil {
		return "", "", err
	}
	if item.Reference.DataURL != "" {
		if staged, ok := takeProviderMedia(ctx, item.Reference.DataURL); ok {
			item.Reference.DataURL = ""
			mime, err := stagedMediaMIMEType(s.mediaTempPath(staged.name), cp.Mode)
			if err != nil {
				return "", "", err
			}
			if persist {
				item.TempName, item.MIMEType = staged.name, mime
				if err := s.saveMediaCheckpoint(task, cp, "download"); err != nil {
					return "", "", err
				}
			}
			return staged.name, mime, nil
		}
		if !persist {
			raw := item.Reference.DataURL
			item.Reference.DataURL = ""
			mime, data, err := decodeProviderDataURL(raw)
			if err != nil {
				return "", "", err
			}
			name, err := s.stageInlineMedia(data)
			return name, mime, err
		}
		if err := s.commitInlineCheckpoint(task, cp); err != nil {
			return "", "", err
		}
		if item.InvalidSource {
			return "", "", errProtocolResultNotReady
		}
		mime, err := stagedMediaMIMEType(s.mediaTempPath(item.TempName), cp.Mode)
		return item.TempName, mime, err
	}
	if persist {
		if err := s.saveMediaCheckpoint(task, cp, "download"); err != nil {
			return "", "", err
		}
	}
	return s.downloadTaskMedia(ctx, config, item.Reference.URL, cp.Mode, limit)
}

func (s *Service) refreshOriginalReference(ctx context.Context, task *model.Task, config providerConfig, cp *mediaCheckpoint, index int) error {
	var result *protocol.Result
	if cp.LegacyPoll == "" && config.registry == nil {
		return errProtocolResultNotReady
	}
	if cp.LegacyPoll != "" {
		fresh, err := refreshPolledMedia(ctx, config, cp)
		if err != nil {
			return err
		}
		result = fresh
	} else {
		adapter, ok := config.registry.Resolve(config.InterfaceType)
		if !ok {
			return errProtocolResultNotReady
		}
		raw, err := s.decryptTaskInputJSON(task.InputJSON)
		if err != nil {
			return err
		}
		var input canvasGenerationInput
		if err := json.Unmarshal([]byte(raw), &input); err != nil {
			return err
		}
		input.Config, input.Mode = config, cp.Mode
		request := protocolRequestFromInput(input)
		if cp.Manifest != nil {
			data, err := executeProtocolRequest(withProviderRequestKind(ctx, "download"), config, *cp.Manifest)
			if err != nil {
				return err
			}
			result, err = parseProtocolResultManifest(ctx, config, adapter, request, cp.SourceTaskID, cp.Mode, *cp.Manifest, data)
			if err != nil {
				return err
			}
		} else {
			state, err := pollProtocolTask(ctx, config, adapter, request, cp.SourceTaskID)
			if err != nil {
				return err
			}
			if state.Status == protocol.StatusFailed || state.Status == protocol.StatusCancelled {
				return errors.New("原任务已不可用")
			}
			if state.Status != protocol.StatusSucceeded || state.Result == nil {
				return errProtocolResultNotReady
			}
			result = state.Result
		}
	}
	refs := result.Images
	if cp.Mode == "video" {
		refs = result.Videos
	}
	if cp.Mode == "audio" {
		refs = result.Audios
	}
	fresh, err := matchOriginalReference(cp.Items, refs, index)
	if err != nil {
		return err
	}
	item := &cp.Items[index]
	if fresh.URL == "" && fresh.DataURL != "" && cp.Mode == "image" {
		item.Reference.URL = ""
		item.Reference.DataURL = fresh.DataURL
		return nil
	}
	if fresh.URL == "" || fresh.URL == item.Reference.URL || len(fresh.URL) > 16384 {
		return errProtocolResultNotReady
	}
	item.Reference.URL = fresh.URL
	item.Reference.ID, item.Reference.Name, item.Reference.Order, item.Reference.ExplicitZeroOrder = fresh.ID, fresh.Name, fresh.Order, fresh.ExplicitZeroOrder
	return nil
}

// 签名可能轮换，数组位置也可能变化。只认唯一身份，空位只能由唯一剩余项补齐。
func matchOriginalReference(items []mediaCheckpointItem, refs []protocol.MediaReference, index int) (protocol.MediaReference, error) {
	var empty protocol.MediaReference
	if len(items) != len(refs) || index < 0 || index >= len(items) {
		return empty, errProtocolResultNotReady
	}
	conflict := errors.New("无法唯一确认原任务作品标识")
	identity := func(r protocol.MediaReference) string {
		switch {
		case r.ID != "":
			return "id:" + r.ID
		case r.Order != 0 || r.ExplicitZeroOrder:
			return "order:" + strconv.Itoa(r.Order)
		case r.Name != "":
			return "name:" + r.Name
		}
		if u, err := url.Parse(r.URL); err == nil && u.Path != "" && u.Path != "/" {
			query := u.Query()
			for key := range query {
				lower := strings.ToLower(key)
				if strings.HasPrefix(lower, "x-amz-") || strings.HasPrefix(lower, "x-oss-") || strings.HasPrefix(lower, "x-goog-") {
					query.Del(key)
					continue
				}
				switch lower {
				case "expires", "signature", "token", "ossaccesskeyid", "key-pair-id", "policy":
					query.Del(key)
				}
			}
			return "path:" + u.Scheme + "://" + u.Host + u.EscapedPath() + "?" + query.Encode()
		}
		return ""
	}
	original := items[index].Reference
	if len(items) == 1 {
		if original.ID != "" && original.ID != refs[0].ID || (original.Order != 0 || original.ExplicitZeroOrder) && (original.Order != refs[0].Order || original.ExplicitZeroOrder != refs[0].ExplicitZeroOrder) || original.Name != "" && original.Name != refs[0].Name {
			return empty, conflict
		}
		return refs[0], nil
	}
	used := make(map[int]bool)
	target := identity(original)
	for i, item := range items {
		key := identity(item.Reference)
		if target != "" && key != target {
			continue
		}
		if key == "" && i == index {
			continue
		}
		if key == "" {
			return empty, conflict
		}
		found := -1
		for j, ref := range refs {
			if key == identity(ref) {
				if found >= 0 || used[j] {
					return empty, conflict
				}
				found = j
			}
		}
		if found < 0 {
			return empty, conflict
		}
		used[found] = true
	}
	if target == "" && (original.URL != "" || items[index].SHA256 != "") {
		return empty, conflict
	}
	for j, ref := range refs {
		if used[j] == (target != "") {
			return ref, nil
		}
	}
	return empty, conflict
}

func refreshPolledMedia(ctx context.Context, config providerConfig, cp *mediaCheckpoint) (*protocol.Result, error) {
	if cp.LegacyPoll == "jimeng" {
		payload, err := pollJiMengTask(ctx, config, cp.SourceTaskID, `{"return_url":true}`)
		if err != nil {
			return nil, err
		}
		return &protocol.Result{Images: jiMengImageReferences(payload)}, nil
	}
	path := "/videos/"
	if cp.LegacyPoll == "ark" {
		path = "/contents/generations/tasks/"
	}
	var state map[string]any
	if err := getJSON(ctx, config, path+cp.SourceTaskID, &state); err != nil {
		return nil, err
	}
	if data, ok := state["data"].(map[string]any); ok {
		state = data
	}
	if id := stringField(state, "id"); id != "" && id != cp.SourceTaskID {
		return nil, errors.New("原视频任务 ID 不匹配")
	}
	raw := newAPIVideoResultURL(state)
	if cp.LegacyPoll == "ark" {
		content, _ := state["content"].(map[string]any)
		raw = stringField(content, "video_url")
	} else if cp.LegacyPoll == "seedance" {
		raw = stringField(state, "video_url")
	}
	return &protocol.Result{Videos: []protocol.MediaReference{{URL: raw}}}, nil
}
