package app

import (
	"errors"
	"fmt"
	"log"
	"os"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func validateUploadSize(size, limitMB int64) error {
	if size <= 0 {
		return BadAuthRequest("上传文件不能为空")
	}
	if limitMB > 0 && size >= megabytes(limitMB) {
		return BadAuthRequest(fmt.Sprintf("单个上传文件必须小于 %d MiB", limitMB))
	}
	return nil
}

// 文件容量在写文件或 OSS 前原子预留，避免并发请求同时超过账号文件容量。
func (s *Service) reserveUserUploadQuota(userID string, size int64) (string, error) {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return "", err
	}
	if err := validateUploadSize(size, policy.Resource.ResourceUploadMB); err != nil {
		return "", err
	}
	storedLimit, err := s.storedFileLimit(userID, policy)
	if err != nil {
		return "", err
	}
	return s.reserveUserStoredFileQuota(userID, size, megabytes(policy.Resource.DailyUploadMB), storedLimit)
}

func (s *Service) ReserveChunkUploadSession(userID, id string, size int64, expires time.Time, maxSessions int) error {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return err
	}
	if err := validateUploadSize(size, policy.Resource.ResourceUploadMB); err != nil {
		return err
	}
	if !expires.After(time.Now()) || maxSessions <= 0 {
		return BadAuthRequest("上传会话参数无效")
	}
	storedLimit, err := s.storedFileLimit(userID, policy)
	if err != nil {
		return err
	}
	err = s.repo.ReserveUploadSession(&model.UploadReservation{ID: id, UserID: userID, Size: size, ExpiresAt: expires}, megabytes(policy.Resource.DailyUploadMB), storedLimit, maxSessions)
	return uploadReservationError(err)
}

// 同一数据盘上只预留尚未写入的分片。已落盘字节已计入文件系统用量。
func (s *Service) PrepareChunkDirectory(id string, size int64) (string, error) {
	dir, err := s.prepareMediaStaging()
	if err != nil {
		return "", err
	}
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	disk := collectSystemDisk(dir)
	if disk.Available && (!disk.Writable || s.availableStagingBytes(disk.FreeBytes) < uint64(size)) {
		return "", StorageCapacityExceeded("分片上传暂存空间不足")
	}
	path, err := os.MkdirTemp(dir, "chunk-"+id+"-")
	if err != nil {
		return "", err
	}
	if s.chunkDiskPending == nil {
		s.chunkDiskPending = make(map[string]int64)
	}
	s.chunkDiskPending[id] = size
	return path, nil
}

// 调用方持有 storageMu。
func (s *Service) availableStagingBytes(free uint64) uint64 {
	for _, size := range s.chunkDiskPending {
		free -= min(free, uint64(size))
	}
	return free
}

func (s *Service) ReleaseChunkDisk(id string, written int64) {
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	if written >= s.chunkDiskPending[id] {
		delete(s.chunkDiskPending, id)
	} else {
		s.chunkDiskPending[id] -= written
	}
}

func (s *Service) RenewChunkUploadSession(userID, id string, expires time.Time) error {
	return uploadReservationError(s.repo.RenewUploadSession(userID, id, expires))
}

func (s *Service) ReleaseChunkUploadSession(userID, id string) error {
	return s.repo.ReleaseUploadSession(userID, id)
}

func uploadReservationError(err error) error {
	if errors.Is(err, repository.ErrUploadSessionLimit) {
		return NewAppError(429, err.Error())
	}
	if errors.Is(err, repository.ErrUploadStorageLimit) {
		return StorageCapacityExceeded("账号文件容量不足，请清理素材或购买存储空间")
	}
	if errors.Is(err, repository.ErrDailyUploadLimitExceeded) {
		return QuotaExceeded(err.Error())
	}
	if errors.Is(err, repository.ErrUploadReservationExpired) {
		return BadAuthRequest(err.Error())
	}
	return err
}

func (s *Service) saveResourceWithinStorageLimit(resource *model.Resource, reservationID string) error {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return err
	}
	storedLimit, err := s.storedFileLimit(resource.UserID, policy)
	if err != nil {
		return err
	}
	return uploadReservationError(s.repo.SaveResourceWithinStorageLimit(resource, storedLimit, megabytes(policy.Resource.DailyUploadMB), reservationID))
}

func (s *Service) reserveGeneratedResourceQuota(userID string, size int64) (string, error) {
	policy, err := s.RuntimePolicy()
	if err != nil {
		return "", err
	}
	storedLimit, err := s.storedFileLimit(userID, policy)
	if err != nil {
		return "", err
	}
	if size <= 0 {
		return "", BadAuthRequest("生成文件不能为空")
	}
	if limit := policy.Resource.GeneratedFileMB; limit > 0 && size > megabytes(limit) {
		return "", BadAuthRequest(fmt.Sprintf("单个生成文件不能超过 %d MiB", limit))
	}
	return s.reserveUserStoredFileQuota(userID, size, megabytes(policy.Resource.DailyUploadMB), storedLimit)
}

func (s *Service) reserveUserStoredFileQuota(userID string, size, dailyLimit, storedLimit int64) (string, error) {
	day := time.Now().UTC().Format("2006-01-02")
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	storedBytes, reserved, err := s.repo.UserFileStorageBytes(userID, "", time.Now())
	if err != nil {
		return "", err
	}
	if s.pendingStorage == nil {
		s.pendingStorage = map[string]int64{}
	}
	if size >= storedLimit-storedBytes-reserved-s.pendingStorage[userID] {
		return "", StorageCapacityExceeded(fmt.Sprintf("账号资源和会话附件已达到 %s 上限，请清理素材或购买存储空间", formatStorageLimit(storedLimit)))
	}
	s.pendingStorage[userID] += size
	if err := s.repo.ReserveDailyUpload(userID, day, size, dailyLimit); err != nil {
		s.decreasePendingStorage(userID, size)
		if dailyLimit > 0 && errors.Is(err, repository.ErrDailyUploadLimitExceeded) {
			return "", QuotaExceeded(fmt.Sprintf("每个账号 UTC 自然日上传总量必须小于 %d MiB", dailyLimit>>20))
		}
		return "", err
	}
	return day, nil
}

func formatStorageLimit(value int64) string {
	if value%(1<<30) == 0 {
		return fmt.Sprintf("%dGB", value>>30)
	}
	return fmt.Sprintf("%dMB", value>>20)
}

func (s *Service) releaseUserUploadQuota(userID string, day string, size int64) {
	if day == "" || size <= 0 {
		return
	}
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	s.decreasePendingStorage(userID, size)
	if err := s.repo.ReleaseDailyUpload(userID, day, size); err != nil {
		log.Printf("release upload quota failed: user=%s day=%s size=%d error=%v", userID, day, size, err)
	}
}

func (s *Service) commitUserUploadQuota(userID string, size int64) {
	if size <= 0 {
		return
	}
	s.storageMu.Lock()
	defer s.storageMu.Unlock()
	s.decreasePendingStorage(userID, size)
}

func (s *Service) decreasePendingStorage(userID string, size int64) {
	remaining := s.pendingStorage[userID] - size
	if remaining > 0 {
		s.pendingStorage[userID] = remaining
		return
	}
	delete(s.pendingStorage, userID)
}
