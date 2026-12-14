package app

import (
	"bufio"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"yingce/backend/internal/model"
)

const pendingMediaPrefix = "checkpoint-"

var errMediaCheckpointPending = errors.New("作品恢复记录暂存中，等待数据库恢复")

func pendingMediaName(task *model.Task) string {
	return pendingMediaPrefix + *mediaUploadKey(task.UserID+"\x00"+task.ID, task.RouteRun)
}

// 加密记录包含完整的内联原件，写入数据库时只保留已发布的文件名。
type pendingMediaRecord struct {
	Previous   string          `json:"previous,omitempty"`
	Name       string          `json:"name"`
	Checkpoint mediaCheckpoint `json:"checkpoint"`
	Inline     map[int]string  `json:"inline,omitempty"`
}

func (s *Service) stashPendingMediaCheckpoint(task *model.Task, checkpoint *mediaCheckpoint) error {
	name := pendingMediaName(task)
	// 分块加密，避免一次把整批 Base64 再复制成多份 JSON、密文及编码后的大字符串。
	record := pendingMediaRecord{Name: name, Previous: mediaCheckpointDigest(task.MediaRecoveryJSON), Checkpoint: *checkpoint}
	record.Checkpoint.Items = slices.Clone(checkpoint.Items)
	for i := range record.Checkpoint.Items {
		ref := &record.Checkpoint.Items[i].Reference
		if ref.DataURL == "" {
			continue
		}
		if record.Inline == nil {
			record.Inline = make(map[int]string)
		}
		record.Inline[i] = mediaCheckpointDigest(ref.DataURL)
		ref.DataURL = ""
	}
	data, err := json.Marshal(record)
	if err != nil {
		return err
	}
	file, err := s.newMediaTemp(0)
	if err != nil {
		return err
	}
	path := file.Name()
	defer os.Remove(path)
	err = s.writePendingRecord(file, string(data), checkpoint)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	// 仅发布完整记录，不覆盖已经由其他租约保存的原件。
	if err := os.Link(path, filepath.Join(dir, name)); err != nil {
		return err
	}
	return syncProtocolVideoDirectory(dir)
}

func (s *Service) writePendingRecord(file *os.File, header string, cp *mediaCheckpoint) error {
	encrypted, err := s.encryptSettingSecret(header)
	if err != nil {
		return err
	}
	if _, err = file.WriteString(encrypted + "\n"); err != nil {
		return err
	}
	for _, item := range cp.Items {
		raw := item.Reference.DataURL
		if raw == "" {
			continue
		}
		for len(raw) > 0 {
			n := min(len(raw), 1<<20)
			chunk, err := s.encryptSettingSecret(raw[:n])
			if err != nil {
				return err
			}
			if _, err = file.WriteString(chunk + "\n"); err != nil {
				return err
			}
			raw = raw[n:]
		}
		if _, err = file.WriteString("\n"); err != nil {
			return err
		}
	}
	return file.Sync()
}

func (s *Service) pendingMediaCheckpoint(name string) (*mediaCheckpoint, error) {
	record, err := s.pendingMediaRecord(name, false)
	if err != nil || record == nil {
		return nil, err
	}
	return &record.Checkpoint, nil
}

func mediaCheckpointDigest(raw string) string {
	if raw == "" {
		return ""
	}
	hash := sha256.New()
	for len(raw) > 0 {
		n := min(len(raw), 1<<20)
		hash.Write([]byte(raw[:n]))
		raw = raw[n:]
	}
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func (s *Service) pendingMediaRecord(name string, restore bool) (*pendingMediaRecord, error) {
	file, err := os.Open(filepath.Join(s.dataDir, "media-staging", name))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	reader := bufio.NewReader(file)
	data, err := reader.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if !strings.HasPrefix(data, encryptedSettingPrefix) {
		return nil, errors.New("作品归档恢复记录未加密")
	}
	plain, err := s.decryptSettingSecret(strings.TrimSuffix(data, "\n"))
	if err != nil {
		return nil, err
	}
	var pending pendingMediaRecord
	if err := json.Unmarshal([]byte(plain), &pending); err != nil || pending.Name != name {
		return nil, errors.New("作品归档恢复记录与任务不匹配")
	}
	if restore {
		for i := range pending.Checkpoint.Items {
			digest, ok := pending.Inline[i]
			if !ok {
				continue
			}
			var raw strings.Builder
			for {
				encoded, err := reader.ReadString('\n')
				if err != nil {
					return nil, err
				}
				if encoded == "\n" {
					break
				}
				if !strings.HasPrefix(encoded, encryptedSettingPrefix) {
					return nil, errors.New("作品暂存分块未加密")
				}
				data, err := s.decryptSettingSecret(strings.TrimSuffix(encoded, "\n"))
				if err != nil {
					return nil, err
				}
				raw.WriteString(data)
			}
			if digest != mediaCheckpointDigest(raw.String()) {
				return nil, errors.New("作品暂存分块校验失败")
			}
			pending.Checkpoint.Items[i].Reference.DataURL = raw.String()
		}
	}
	return &pending, nil
}

func (s *Service) restorePendingMediaCheckpoint(task *model.Task) error {
	name := pendingMediaName(task)
	record, err := s.pendingMediaRecord(name, true)
	if err != nil || record == nil {
		return err
	}
	// 数据库已提交、清理记录前崩溃时，不能用旧的恢复记录覆盖后续进度。
	if record.Previous == mediaCheckpointDigest(task.MediaRecoveryJSON) {
		if err := s.commitPendingMedia(task, &record.Checkpoint); err != nil {
			return err
		}
	} else if task.MediaRecoveryJSON == "" {
		return errors.New("作品恢复记录缺少对应的数据库检查点")
	}
	s.removePendingMedia(task)
	return nil
}

func (s *Service) commitPendingMedia(task *model.Task, cp *mediaCheckpoint) error {
	for i := range cp.Items {
		item := &cp.Items[i]
		if item.Reference.DataURL == "" {
			continue
		}
		_, data, err := decodeProviderDataURL(item.Reference.DataURL)
		item.Reference.DataURL = ""
		if err != nil || len(data) == 0 {
			item.InvalidSource = item.Reference.URL == ""
			item.MIMEType = ""
			continue
		}
		name, err := s.stageInlineMedia(data)
		if err != nil {
			return err
		}
		if err = s.publishMediaTemp(name, item.TempName); err != nil {
			return err
		}
	}
	return s.writeMediaCheckpoint(task, cp, "download")
}

func (s *Service) removePendingMedia(task *model.Task) {
	if err := os.Remove(filepath.Join(s.dataDir, "media-staging", pendingMediaName(task))); err != nil && !errors.Is(err, os.ErrNotExist) {
		_ = s.log(task.UserID, task.ID, "warn", "清理已提交的恢复记录失败", "")
	}
}
