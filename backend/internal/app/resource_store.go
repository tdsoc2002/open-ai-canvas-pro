// 资源写入：上传、URL 导入、生成结果落盘与失败重试。
//
// 写入先落对象存储再登记 Resource 行；对象存储失败时明确报错，不静默降级到本地盘。

package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gabriel-vasile/mimetype"
	"gorm.io/gorm"
	"yingce/backend/internal/assets"
	"yingce/backend/internal/model"
)

func (s *Service) resourceObjectPath(key string) string {
	return filepath.Join(s.dataDir, "resources", filepath.FromSlash(key))
}

func (s *Service) UploadResource(userID string, header *multipart.FileHeader, kind string, width int, height int, durationMs int64, uploadIdentity ...string) (*model.Resource, error) {
	return s.uploadResource(userID, header, kind, width, height, durationMs, false, uploadIdentity...)
}

// uploadLocalResource keeps small system-owned assets on the server even when
// the uploader or platform has enabled object storage. The resource still uses
// the normal database record and persistent data directory lifecycle.
func (s *Service) uploadLocalResource(userID string, header *multipart.FileHeader, kind string, width int, height int, durationMs int64, uploadIdentity ...string) (*model.Resource, error) {
	return s.uploadResource(userID, header, kind, width, height, durationMs, true, uploadIdentity...)
}

func (s *Service) uploadResource(userID string, header *multipart.FileHeader, kind string, width int, height int, durationMs int64, forceLocal bool, uploadIdentity ...string) (*model.Resource, error) {
	if header == nil {
		return nil, BadAuthRequest("请选择要上传的文件")
	}
	uploadKey := normalizedResourceUploadKey(uploadIdentity)
	existing, err := s.resourceForUploadKey(userID, uploadKey)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.Status == model.ResourceStatusPending {
		return nil, resourceUploadInProgress()
	}
	file, err := header.Open()
	if err != nil {
		return nil, err
	}
	defer file.Close()

	mimeType, err := detectUploadedMimeType(file)
	if err != nil {
		return nil, err
	}
	if !(forceLocal && (kind == "live2d" || kind == "agent-avatar-bundle")) {
		kind = uploadedResourceKind(mimeType)
	}
	if existing != nil {
		return s.retryStoredResource(userID, existing, kind, mimeType, header.Size, file)
	}
	day, err := s.reserveUserUploadQuota(userID, header.Size)
	if err != nil {
		return nil, err
	}
	resource, stored, err := s.storeResource(userID, kind, header.Filename, mimeType, header.Size, width, height, durationMs, file, uploadKey, forceLocal)
	if err != nil {
		s.releaseUserUploadQuota(userID, day, header.Size)
	} else if stored {
		s.commitUserUploadQuota(userID, header.Size)
	} else {
		s.releaseUserUploadQuota(userID, day, header.Size)
	}
	return resource, err
}

// UploadResourceFile 接收已完整落盘的本地文件（分片上传合并后调用）。
// 它与 UploadResource 共享资源幂等、媒体探测、配额和持久化语义。
func (s *Service) UploadResourceFile(userID string, fileName string, size int64, kind string, width int, height int, durationMs int64, file io.ReadSeeker, uploadIdentity ...string) (*model.Resource, error) {
	return s.uploadResourceFile(context.Background(), userID, "", fileName, size, kind, width, height, durationMs, file, uploadIdentity...)
}

func (s *Service) UploadReservedResourceFile(userID, reservationID, fileName string, size int64, kind string, width, height int, durationMs int64, file io.ReadSeeker, uploadIdentity ...string) (*model.Resource, error) {
	if reservationID == "" {
		return nil, BadAuthRequest("上传会话不存在")
	}
	defer func() {
		if err := s.ReleaseChunkUploadSession(userID, reservationID); err != nil {
			log.Printf("release upload session failed: %v", err)
		}
	}()
	return s.uploadResourceFile(context.Background(), userID, reservationID, fileName, size, kind, width, height, durationMs, file, uploadIdentity...)
}

// CompleteChunkUpload 失败时保留预留，允许会话用原幂等键重试。
func (s *Service) CompleteChunkUpload(ctx context.Context, ttl time.Duration, renew func() error, userID, id, fileName string, size int64, kind string, width, height int, durationMs int64, file io.ReadSeeker, key string) (*model.Resource, error) {
	if err := renew(); err != nil {
		return nil, err
	}
	ctx, stop := withMediaLease(ctx, ttl, renew)
	defer stop()
	return s.uploadResourceFile(ctx, userID, id, fileName, size, kind, width, height, durationMs, file, key)
}

func (s *Service) uploadResourceFile(ctx context.Context, userID, reservationID, fileName string, size int64, kind string, width int, height int, durationMs int64, file io.ReadSeeker, uploadIdentity ...string) (*model.Resource, error) {
	if file == nil || size <= 0 {
		return nil, BadAuthRequest("请选择要上传的文件")
	}
	uploadKey := normalizedResourceUploadKey(uploadIdentity)
	existing, err := s.resourceForUploadKey(userID, uploadKey)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.Status == model.ResourceStatusPending {
		return nil, resourceUploadInProgress()
	}
	mimeType, err := detectUploadedMimeType(file)
	if err != nil {
		return nil, err
	}
	kind = uploadedResourceKind(mimeType)
	if existing != nil {
		return s.retryStoredResourceContext(ctx, userID, existing, kind, mimeType, size, file, reservationID)
	}
	if reservationID != "" {
		resource, _, err := s.storeResourceWithWriter(userID, kind, fileName, mimeType, size, width, height, durationMs, file, uploadKey, false, s.resourceWriter(ctx), reservationID)
		return resource, err
	}
	day, err := s.reserveUserUploadQuota(userID, size)
	if err != nil {
		return nil, err
	}
	resource, stored, err := s.storeResourceWithWriter(userID, kind, fileName, mimeType, size, width, height, durationMs, file, uploadKey, false, s.resourceWriter(ctx))
	if err != nil {
		s.releaseUserUploadQuota(userID, day, size)
	} else if stored {
		s.commitUserUploadQuota(userID, size)
	} else {
		s.releaseUserUploadQuota(userID, day, size)
	}
	return resource, err
}

func detectUploadedMimeType(file io.ReadSeeker) (string, error) {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return "", err
	}
	detected, err := mimetype.DetectReader(file)
	_, seekErr := file.Seek(0, io.SeekStart)
	if err != nil || seekErr != nil {
		return "", errors.Join(err, seekErr)
	}
	return strings.TrimSpace(strings.Split(detected.String(), ";")[0]), nil
}

func uploadedResourceKind(mimeType string) string {
	if !assets.InlineMediaType(mimeType) {
		return "file"
	}
	return normalizeResourceKind("", mimeType)
}

func (s *Service) ImportResourceURL(ctx context.Context, userID string, rawURL string, kind string, width int, height int, durationMs int64, uploadIdentity ...string) (*model.Resource, error) {
	uploadKey := normalizedResourceUploadKey(uploadIdentity)
	existing, err := s.resourceForUploadKey(userID, uploadKey)
	if err != nil {
		return nil, err
	}
	if existing != nil && existing.Status == model.ResourceStatusPending {
		return nil, resourceUploadInProgress()
	}
	var replacement int64
	if existing != nil && existing.Status == model.ResourceStatusReady {
		replacement = existing.Size
	}
	limit, err := s.mediaDownloadLimit(userID, replacement, 0)
	if err != nil {
		return nil, err
	}
	payload, err := s.downloadRemoteResource(ctx, rawURL, limit)
	if err != nil {
		// 同一幂等键重试时，超过已保存文件的大小属于内容冲突。
		var appErr *AppError
		if replacement > 0 && limit == replacement && errors.As(err, &appErr) && appErr.Reason == ReasonStorageCapacity {
			return nil, NewAppError(http.StatusConflict, "上传幂等标识已用于其他文件")
		}
		return nil, err
	}
	defer payload.close()
	return s.storeFetchedResource(ctx, userID, existing, uploadKey, payload.fileName, payload.file, payload.size, width, height, durationMs)
}

// storeFetchedResource 保存服务端已取得的文件（远程导入、姿势库选用），
// 与普通上传共用媒体探测、上传幂等键和账号文件容量统计。
func (s *Service) storeFetchedResource(ctx context.Context, userID string, existing *model.Resource, uploadKey *string, fileName string, file io.ReadSeeker, size int64, width, height int, durationMs int64) (*model.Resource, error) {
	mimeType, err := detectUploadedMimeType(file)
	if err != nil {
		return nil, err
	}
	kind := uploadedResourceKind(mimeType)
	if kind == "image" && (width <= 0 || height <= 0) {
		if cfg, _, err := image.DecodeConfig(file); err == nil {
			width, height = cfg.Width, cfg.Height
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return nil, err
		}
	}
	if existing != nil {
		return s.retryStoredResourceContext(ctx, userID, existing, kind, mimeType, size, file)
	}
	day, err := s.reserveUserUploadQuota(userID, size)
	if err != nil {
		return nil, err
	}
	resource, stored, err := s.storeResourceWithWriter(userID, kind, fileName, mimeType, size, width, height, durationMs, file, uploadKey, false, s.resourceWriter(ctx))
	if err != nil {
		s.releaseUserUploadQuota(userID, day, size)
	} else if stored {
		s.commitUserUploadQuota(userID, size)
	} else {
		s.releaseUserUploadQuota(userID, day, size)
	}
	return resource, err
}

func normalizedResourceUploadKey(values []string) *string {
	if len(values) == 0 || strings.TrimSpace(values[0]) == "" {
		return nil
	}
	digest := sha256.Sum256([]byte(strings.TrimSpace(values[0])))
	value := hex.EncodeToString(digest[:])
	return &value
}

func (s *Service) resourceForUploadKey(userID string, uploadKey *string) (*model.Resource, error) {
	if uploadKey == nil {
		return nil, nil
	}
	resource, err := s.repo.ResourceByUploadKey(userID, *uploadKey)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return resource, err
}

// CompletedChunkUpload 只回读当前工作区的已完成原件。分片合并的响应丢失时不再预留和写入文件。
func (s *Service) CompletedChunkUpload(userID, identity string, size int64) (*model.Resource, error) {
	resource, err := s.resourceForUploadKey(userID, normalizedResourceUploadKey([]string{identity}))
	if err != nil || resource == nil {
		return nil, err
	}
	if size > 0 && resource.Size != size {
		return nil, NewAppError(http.StatusConflict, "上传幂等标识已用于其他文件")
	}
	if resource.Status == model.ResourceStatusPending {
		return nil, resourceUploadInProgress()
	}
	if resource.Status != model.ResourceStatusReady {
		return nil, nil
	}
	resource.PublicURL = ""
	return resource, nil
}

func resourceUploadInProgress() *AppError {
	err := NewAppError(http.StatusConflict, "相同素材正在上传，请稍后重试")
	err.Retryable = true
	return err
}

func (s *Service) OpenResource(userID string, id string) (*model.Resource, io.ReadCloser, error) {
	stream, err := s.OpenResourceRange(userID, id, "")
	if err != nil {
		return nil, nil, err
	}
	return stream.Resource, stream.Body, nil
}

func (s *Service) OpenResourceRange(userID string, id string, rangeHeader string) (*ResourceStream, error) {
	resource, err := s.repo.ResourceForUser(userID, id)
	if err != nil {
		return nil, err
	}
	return s.openResourceRange(userID, resource, rangeHeader)
}

func (s *Service) openResourceRange(userID string, resource *model.Resource, rangeHeader string) (*ResourceStream, error) {
	if resource.Status != model.ResourceStatusReady {
		return nil, BadAuthRequest("资源尚未上传完成")
	}
	if resource.Provider == "local" {
		body, err := os.Open(s.resourceObjectPath(resource.ObjectKey))
		if err != nil {
			return nil, err
		}
		return &ResourceStream{Resource: resource, Body: body, StatusCode: http.StatusOK, ContentLength: resource.Size, AcceptRanges: "bytes"}, nil
	}
	setting, err := s.ossSettingForResource(userID, resource)
	if err != nil {
		return nil, err
	}
	if setting.AccessKeyID == "" || setting.AccessKeySecret == "" {
		return nil, errors.New("对象存储访问密钥不可用")
	}
	setting.Provider = firstNonEmpty(resource.Provider, setting.Provider)
	setting.Endpoint = firstNonEmpty(resource.Endpoint, setting.Endpoint)
	setting.Bucket = firstNonEmpty(resource.Bucket, setting.Bucket)
	setting = s.storageSettingWithRuntimePolicy(setting)
	rangeHeader = normalizeSingleByteRange(rangeHeader)
	if setting.Provider == tencentCOSProvider && rangeHeader == "" {
		setting.Runtime.TransferTimeout = setting.COSTransferTimeout(resource.Size)
	}
	stream, err := getOriginOSSObjectRange(setting, resource.ObjectKey, rangeHeader)
	if err != nil {
		return nil, err
	}
	return &ResourceStream{Resource: resource, Body: stream.Body, ETag: stream.ETag, StatusCode: stream.StatusCode, ContentLength: stream.ContentLength, ContentRange: stream.ContentRange, AcceptRanges: stream.AcceptRanges}, nil
}

func (s *Service) storeResource(userID string, kind string, fileName string, mimeType string, size int64, width int, height int, durationMs int64, body io.Reader, uploadKey *string, forceLocal bool, reservationIDs ...string) (*model.Resource, bool, error) {
	return s.storeResourceWithWriter(userID, kind, fileName, mimeType, size, width, height, durationMs, body, uploadKey, forceLocal, s.storeResourceObject, reservationIDs...)
}

func (s *Service) resourceWriter(ctx context.Context) func(*model.Resource, ossSettingValue, io.Reader) (string, error) {
	return func(resource *model.Resource, setting ossSettingValue, body io.Reader) (string, error) {
		return s.storeResourceObjectContext(ctx, resource, setting, body)
	}
}

// Preserve the storage boundary so callers can distinguish upload failures from database failures.
type resourceObjectWriteError struct {
	provider string
	err      error
}

func (e *resourceObjectWriteError) Error() string { return e.err.Error() }
func (e *resourceObjectWriteError) Unwrap() error { return e.err }

func (s *Service) storeResourceWithWriter(userID string, kind string, fileName string, mimeType string, size int64, width int, height int, durationMs int64, body io.Reader, uploadKey *string, forceLocal bool, writeObject func(*model.Resource, ossSettingValue, io.Reader) (string, error), reservationIDs ...string) (*model.Resource, bool, error) {
	reservationID := ""
	if len(reservationIDs) > 0 {
		reservationID = reservationIDs[0]
	}
	// Live2D is reserved for the administrator's validated local import path.
	if !(forceLocal && (kind == "live2d" || kind == "agent-avatar-bundle")) {
		kind = normalizeResourceKind(kind, mimeType)
	}
	if existing, err := s.resourceForUploadKey(userID, uploadKey); err != nil {
		return nil, false, err
	} else if existing != nil {
		if existing.Status == model.ResourceStatusReady {
			if err := validateResourceUploadIdentity(existing, kind, mimeType, size); err != nil {
				return nil, false, err
			}
			return existing, false, nil
		}
		return nil, false, resourceUploadInProgress()
	}
	now := time.Now()
	var setting ossSettingValue
	var storageSettingID string
	var useOSS bool
	var err error
	if !forceLocal {
		setting, storageSettingID, useOSS, err = s.resourceWriteStorage()
		if err != nil {
			return nil, false, err
		}
	}
	provider := "local"
	objectKey := localObjectKey(userID, kind, fileName, mimeType, now)
	resource := model.Resource{ID: newID(), UserID: userID, Kind: kind, Status: model.ResourceStatusPending, Provider: provider, ObjectKey: objectKey, MimeType: mimeType, Size: size, Width: width, Height: height, DurationMs: durationMs, UploadKey: uploadKey, CreatedAt: now, UpdatedAt: now}
	if useOSS {
		provider = setting.Provider
		objectKey = ossObjectKey(setting, userID, kind, fileName, mimeType, now)
		resource.Provider = provider
		resource.Endpoint = setting.Endpoint
		resource.Bucket = setting.Bucket
		resource.StorageSettingID = storageSettingID
		resource.ObjectKey = objectKey
	}
	if err := s.repo.CreateResource(&resource); err != nil {
		if existing, lookupErr := s.resourceForUploadKey(userID, uploadKey); lookupErr == nil && existing != nil {
			if existing.Status == model.ResourceStatusReady {
				if err := validateResourceUploadIdentity(existing, kind, mimeType, size); err != nil {
					return nil, false, err
				}
				return existing, false, nil
			}
			return nil, false, resourceUploadInProgress()
		}
		return nil, false, err
	}
	var etag string
	etag, err = writeObject(&resource, setting, body)
	resource.UpdatedAt = time.Now()
	if err != nil {
		err = &resourceObjectWriteError{provider: resource.Provider, err: err}
		resource.Status = model.ResourceStatusFailed
		resource.Error = err.Error()
		if saveErr := s.repo.SaveResource(&resource); saveErr != nil {
			return nil, true, errors.Join(err, fmt.Errorf("记录资源失败状态失败：%w", saveErr))
		}
		return nil, true, err
	}
	resource.Status = model.ResourceStatusReady
	resource.ETag = etag
	if err := s.saveResourceWithinStorageLimit(&resource, reservationID); err != nil {
		cleanupErr := s.deleteStoredResourceObject(userID, &resource)
		if cleanupErr == nil {
			if deleteErr := s.repo.DeleteResource(userID, resource.ID); deleteErr != nil {
				return nil, true, errors.Join(err, fmt.Errorf("清理资源记录失败：%w", deleteErr))
			}
			return nil, true, fmt.Errorf("保存资源就绪状态失败：%w", err)
		}

		resource.Status = model.ResourceStatusFailed
		resource.Error = fmt.Sprintf("保存资源就绪状态失败，物理对象清理失败：%v", cleanupErr)
		statusErr := s.repo.SaveResource(&resource)
		if statusErr != nil {
			return nil, true, errors.Join(err, cleanupErr, fmt.Errorf("记录资源失败状态失败：%w", statusErr))
		}
		return nil, true, errors.Join(err, fmt.Errorf("清理已上传资源对象失败：%w", cleanupErr))
	}
	s.recordActivity(userID, "resource", 1)
	s.maybeStartPlaybackTranscode(&resource)
	return &resource, true, nil
}

func writeLocalResourceObject(filePath string, body io.Reader) error {
	if err := os.MkdirAll(filepath.Dir(filePath), 0o750); err != nil {
		return err
	}
	file, err := os.OpenFile(filePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(file, body)
	closeErr := file.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}

// storeResourceObject writes to the configured origin. When object storage is
// enabled, a failed origin write must fail the resource instead of silently
// changing its storage location to local disk.
func (s *Service) storeResourceObject(resource *model.Resource, setting ossSettingValue, body io.Reader) (string, error) {
	return s.storeResourceObjectContext(context.Background(), resource, setting, body)
}

func (s *Service) storeResourceObjectContext(ctx context.Context, resource *model.Resource, setting ossSettingValue, body io.Reader) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if resource == nil {
		return "", errors.New("资源不存在")
	}
	body = trackMediaRead(ctx, body)
	if resource.Provider == "local" {
		return "", writeLocalResourceObject(filepath.Join(s.dataDir, "resources", filepath.FromSlash(resource.ObjectKey)), body)
	}
	return putOSSObjectContext(ctx, s.storageSettingWithRuntimePolicy(setting), resource.ObjectKey, resource.MimeType, resource.Size, body)
}

func (s *Service) retryStoredResource(userID string, resource *model.Resource, kind string, mimeType string, size int64, body io.Reader, reservationIDs ...string) (*model.Resource, error) {
	return s.retryStoredResourceContext(context.Background(), userID, resource, kind, mimeType, size, body, reservationIDs...)
}

func (s *Service) retryStoredResourceContext(ctx context.Context, userID string, resource *model.Resource, kind string, mimeType string, size int64, body io.Reader, reservationIDs ...string) (*model.Resource, error) {
	if resource == nil {
		return nil, errors.New("资源不存在")
	}
	if resource.Status != model.ResourceStatusFailed && resource.Status != model.ResourceStatusReady {
		return nil, resourceUploadInProgress()
	}
	kind = normalizeResourceKind(kind, mimeType)
	if err := validateResourceUploadIdentity(resource, kind, mimeType, size); err != nil {
		return nil, err
	}
	if resource.Status == model.ResourceStatusReady {
		return resource, nil
	}
	setting, err := s.ossSettingForResourceRetry(userID, resource)
	if err != nil {
		return nil, err
	}
	claimed, err := s.repo.ClaimFailedResourceUpload(userID, resource.ID)
	if err != nil {
		return nil, err
	}
	if !claimed {
		latest, latestErr := s.repo.ResourceForUser(userID, resource.ID)
		if latestErr == nil && latest.Status == model.ResourceStatusReady {
			if err := validateResourceUploadIdentity(latest, kind, mimeType, size); err != nil {
				return nil, err
			}
			return latest, nil
		}
		return nil, resourceUploadInProgress()
	}
	resource.Status = model.ResourceStatusPending
	resource.Error = ""
	resource.UpdatedAt = time.Now()
	// 失败和待写入记录不占用已用容量。分片复用原预留，普通重试需在写入前重新申请。
	var day, reservationID string
	if len(reservationIDs) > 0 {
		reservationID = reservationIDs[0]
	}
	if reservationID == "" {
		day, err = s.reserveUserUploadQuota(userID, size)
	}
	if err != nil {
		resource.Status = model.ResourceStatusFailed
		resource.Error = err.Error()
		resource.UpdatedAt = time.Now()
		if saveErr := s.repo.SaveResource(resource); saveErr != nil {
			return nil, errors.Join(err, fmt.Errorf("恢复资源重试失败状态失败：%w", saveErr))
		}
		return nil, err
	}
	var etag string
	etag, err = s.storeResourceObjectContext(ctx, resource, setting, body)
	resource.UpdatedAt = time.Now()
	if err != nil {
		s.releaseUserUploadQuota(userID, day, size)
		resource.Status = model.ResourceStatusFailed
		resource.Error = err.Error()
		if saveErr := s.repo.SaveResource(resource); saveErr != nil {
			return nil, errors.Join(err, fmt.Errorf("记录资源重试失败状态失败：%w", saveErr))
		}
		return nil, err
	}
	resource.Status = model.ResourceStatusReady
	resource.ETag = etag
	if err := s.saveResourceWithinStorageLimit(resource, reservationID); err != nil {
		s.releaseUserUploadQuota(userID, day, size)
		if cleanupErr := s.deleteStoredResourceObject(userID, resource); cleanupErr != nil {
			err = errors.Join(err, fmt.Errorf("清理已上传资源对象失败：%w", cleanupErr))
		}
		resource.Status = model.ResourceStatusFailed
		resource.Error = "保存资源重试就绪状态失败"
		if saveErr := s.repo.SaveResource(resource); saveErr != nil {
			return nil, errors.Join(err, fmt.Errorf("记录资源重试失败状态失败：%w", saveErr))
		}
		return nil, fmt.Errorf("保存资源重试就绪状态失败：%w", err)
	}
	if day != "" {
		s.commitUserUploadQuota(userID, size)
	}
	s.recordActivity(userID, "resource", 1)
	s.maybeStartPlaybackTranscode(resource)
	return resource, nil
}

func validateResourceUploadIdentity(resource *model.Resource, kind, mimeType string, size int64) error {
	if resource.Size != size || resource.Kind != kind || resource.MimeType != mimeType {
		return NewAppError(http.StatusConflict, "上传幂等标识已用于其他文件")
	}
	return nil
}
