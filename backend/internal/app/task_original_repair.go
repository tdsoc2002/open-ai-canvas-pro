package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func (s *Service) fetchOriginalOutput(ctx context.Context, task *model.Task, cp *mediaCheckpoint, index int, replacementBytes int64) (string, error) {
	raw, err := s.decryptTaskInputJSON(task.InputJSON)
	if err != nil {
		return "", err
	}
	var input canvasGenerationInput
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return "", err
	}
	config := input.Config
	if config.BaseURL == "" && config.ChannelID == "" && cp.SourceConfig != nil {
		config = *cp.SourceConfig
	}
	if config.BaseURL != "" || config.ChannelID != "" {
		config, err = s.resolveProviderConfig(config, task)
		if err != nil {
			return "", err
		}
	}
	ctx, cleanup := s.withProviderMedia(ctx, task.UserID, cp.Mode, replacementBytes)
	defer cleanup()
	ctx = withProviderRequestKind(withProviderAnalytics(ctx, s, *task), "download")
	item := &cp.Items[index]
	if cp.OriginalImageRequest != nil && len(cp.Items) == 1 {
		data, _, err := executeProtocolBinaryRequest(ctx, config, *cp.OriginalImageRequest)
		if err != nil {
			return "", err
		}
		if len(data) < 256 {
			if staged, ok := takeProviderMedia(ctx, base64.StdEncoding.EncodeToString(data)); ok {
				return staged.name, nil
			}
		}
		return s.stageInlineMedia(data)
	}
	if cp.VideoResultRequest != nil && len(cp.Items) == 1 {
		name := "result-" + newID()
		item.TempName = name
		data, err := s.fetchVideoContent(ctx, task, config, cp, replacementBytes)
		if err != nil {
			return "", err
		}
		if len(data) != 0 {
			return "", errProtocolResultNotReady
		}
		return name, nil
	}
	name, _, err := s.downloadOriginalReference(ctx, task, config, cp, index, false, replacementBytes)
	return name, err
}

// 先登记路径，再下载并原子发布。摘要落库失败也能从同一路径恢复。
func (s *Service) stageOriginalOutput(ctx context.Context, task *model.Task, cp *mediaCheckpoint, row *model.TaskMediaOutput) (string, string, error) {
	if row.StagedName == "" {
		row.StagedName = "result-" + newID()
		if err := s.repo.StageMediaOutput(row); err != nil {
			return "", "", err
		}
	}
	path := s.mediaTempPath(row.StagedName)
	if path == "" {
		return "", "", repository.ErrTaskStateConflict
	}
	if _, err := os.Lstat(path); err == nil {
		mime, digest, size, err := inspectStagedOriginal(ctx, path, row)
		if err == nil {
			if row.Digest == "" || row.Size == 0 {
				row.Digest, row.Size = digest, size
				if err := s.repo.StageMediaOutput(row); err != nil {
					return "", "", err
				}
			}
			return path, mime, nil
		}
		if !errors.Is(err, errMediaObjectMissing) {
			return "", "", err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", "", err
	}
	var replacementBytes int64
	if row.State == model.MediaRepair {
		replacementBytes = row.Size
	}
	name, err := s.fetchOriginalOutput(ctx, task, cp, row.OutputIndex, replacementBytes)
	if err != nil {
		return "", "", err
	}
	temp := s.mediaTempPath(name)
	defer os.Remove(temp)
	mime, digest, size, err := inspectStagedOriginal(ctx, temp, row)
	if err != nil {
		return "", "", err
	}
	if err := s.publishMediaTemp(name, row.StagedName); err != nil {
		return "", "", err
	}
	row.Digest, row.Size = digest, size
	if err := s.repo.StageMediaOutput(row); err != nil {
		return "", "", err
	}
	return path, mime, nil
}

func inspectStagedOriginal(ctx context.Context, path string, row *model.TaskMediaOutput) (string, string, int64, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return "", "", 0, err
	}
	if !info.Mode().IsRegular() || row.Size != 0 && row.Size != info.Size() {
		return "", "", 0, errMediaObjectMissing
	}
	digest, err := mediaFileDigestContext(ctx, path)
	if err != nil {
		return "", "", 0, err
	}
	if row.Digest != "" && digest != row.Digest {
		return "", "", 0, errMediaObjectMissing
	}
	mime, err := stagedMediaMIMEType(path, row.Kind)
	if err != nil {
		return "", "", 0, err
	}
	if row.State == model.MediaSupplement {
		f, err := os.Open(path)
		if err != nil {
			return "", "", 0, err
		}
		_, _, err = inspectArchiveImage(ctx, f, mime)
		f.Close()
		if err != nil {
			return "", "", 0, err
		}
	}
	return mime, digest, info.Size(), nil
}

func (s *Service) repairArchivedOutput(ctx context.Context, task *model.Task, cp *mediaCheckpoint, row *model.TaskMediaOutput) error {
	item := cp.Items[row.OutputIndex]
	if item.SHA256 == "" || item.SHA256 != row.Digest || row.ResourceID == "" {
		return repository.ErrTaskStateConflict
	}
	resource, err := s.repo.ResourceForUser(task.UserID, item.ResourceID)
	if err != nil {
		return err
	}
	if resource.Status != model.ResourceStatusReady || resource.Kind != row.Kind || resource.UploadKey == nil || *resource.UploadKey != *mediaUploadKey(task.ID, row.OutputIndex) {
		return repository.ErrTaskStateConflict
	}
	err = s.checkArchivedDigestContext(ctx, resource, item.SHA256)
	if err == nil || s.tryRestoreOriginal(resource) {
		return nil
	}
	if !errors.Is(err, errMediaObjectMissing) {
		return err
	}
	row.Size = resource.Size
	path, _, err := s.stageOriginalOutput(ctx, task, cp, row)
	if err != nil {
		return err
	}
	current, err := s.repo.ResourceForUser(task.UserID, item.ResourceID)
	if err != nil {
		return err
	}
	if current.Provider != resource.Provider || current.ObjectKey != resource.ObjectKey || current.Bucket != resource.Bucket || current.Endpoint != resource.Endpoint || current.StorageSettingID != resource.StorageSettingID || current.Status != model.ResourceStatusReady || current.Size != resource.Size {
		return repository.ErrTaskStateConflict
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	if resource.Provider == "local" {
		err = replaceLocalOriginal(s.resourceObjectPath(resource.ObjectKey), file)
	} else {
		setting, settingErr := s.ossSettingForResourceRetry(task.UserID, resource)
		if settingErr != nil {
			return settingErr
		}
		_, err = s.storeResourceObjectContext(ctx, resource, setting, file)
	}
	if err != nil {
		return err
	}
	return s.verifyArchivedBytesContext(ctx, resource, item.SHA256)
}

func replaceLocalOriginal(path string, source io.Reader) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0750); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".original-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = io.Copy(file, source); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Rename(file.Name(), path); err != nil {
		return err
	}
	return syncProtocolVideoDirectory(dir)
}
