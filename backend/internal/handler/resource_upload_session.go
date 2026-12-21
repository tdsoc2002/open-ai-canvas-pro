package handler

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"golang.org/x/sync/singleflight"

	"yingce/backend/internal/model"
	"yingce/backend/internal/service"
)

// 分片上传会话：把“导入本地媒体”拆成 开始→逐片→合并 三段，单片上限 8MB，
// 整体文件仍遵守资源单文件上限；收片前在数据库预留日额度和存储容量。
// 分片路由需要粘性路由，内存会话失效后重传；配额预留跨实例共享并按时间到期。
const (
	chunkUploadChunkSize   = 8 << 20
	chunkUploadSlackBytes  = 64 << 10 // MaxBytesReader 允许的超片余量
	chunkUploadTTL         = 90 * time.Minute
	chunkUploadMaxPerUser  = 32
	chunkUploadBodyCapJSON = 16 << 10
)

type chunkedUploadSession struct {
	mu             sync.Mutex
	closed         bool
	expiry         *time.Timer
	release        func() error
	ID             string
	UserID         string
	FileName       string
	Kind           string
	Size           int64
	Width          int
	Height         int
	DurationMs     int64
	IdempotencyKey string
	ChunkCount     int
	Dir            string
	CreatedAt      time.Time
}

var chunkUploadSessions = struct {
	sync.Mutex
	starts singleflight.Group
	m      map[string]*chunkedUploadSession
	active map[string]*chunkedUploadSession
}{m: make(map[string]*chunkedUploadSession), active: make(map[string]*chunkedUploadSession)}

func (s *chunkedUploadSession) identity() string {
	return s.UserID + "\x00" + s.IdempotencyKey
}

func newUploadSessionID() string {
	raw := make([]byte, 12)
	if _, err := rand.Read(raw); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(raw)
}

func (s *chunkedUploadSession) chunkPath(index int) string {
	return filepath.Join(s.Dir, fmt.Sprintf("chunk-%d", index))
}

func (s *chunkedUploadSession) hasAllChunks() bool {
	for i := 0; i < s.ChunkCount; i++ {
		info, err := os.Stat(s.chunkPath(i))
		if err != nil || info.Size() != s.chunkSizeAt(i) {
			return false
		}
	}
	return true
}

// chunkSizeAt 返回第 index 片的期望字节数（末片按文件余量，其余固定 chunkSize）。
func (s *chunkedUploadSession) chunkSizeAt(index int) int64 {
	if index == s.ChunkCount-1 {
		rest := s.Size - int64(index)*chunkUploadChunkSize
		if rest < 0 {
			return 0
		}
		return rest
	}
	return chunkUploadChunkSize
}

func registerChunkSession(session *chunkedUploadSession, ttl time.Duration) {
	chunkUploadSessions.Lock()
	defer chunkUploadSessions.Unlock()
	chunkUploadSessions.m[session.ID] = session
	if session.IdempotencyKey != "" {
		chunkUploadSessions.active[session.identity()] = session
	}
	session.expiry = time.AfterFunc(ttl, func() {
		session.mu.Lock()
		defer session.mu.Unlock()
		if !session.closed {
			if err := dropChunkSession(session.ID); err != nil {
				log.Printf("release expired upload session failed: %v", err)
			}
		}
	})
}

func takeChunkSession(id string) *chunkedUploadSession {
	chunkUploadSessions.Lock()
	defer chunkUploadSessions.Unlock()
	return chunkUploadSessions.m[id]
}

// 调用方持有会话锁，磁盘及数据库清理不持有全局锁。
func dropChunkSession(id string) error {
	chunkUploadSessions.Lock()
	session := chunkUploadSessions.m[id]
	delete(chunkUploadSessions.m, id)
	if session != nil && session.IdempotencyKey != "" {
		delete(chunkUploadSessions.active, session.identity())
	}
	chunkUploadSessions.Unlock()
	if session == nil {
		return nil
	}
	session.closed = true
	session.expiry.Stop()
	var err error
	if session.release != nil {
		err = session.release()
	}
	return errors.Join(err, os.RemoveAll(session.Dir))
}

func replayChunkCompletion(c *gin.Context, svc *service.Service, ownerKey string) {
	resource, err := svc.CompletedChunkUpload(ownerKey, c.GetHeader("X-Idempotency-Key"), 0)
	if err != nil {
		failService(c, err)
	} else if resource == nil {
		fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期，请重新导入"))
	} else {
		ok(c, gin.H{"resource": resource})
	}
}

// RegisterChunkedUploadRoutes 注册分片上传、合并和取消接口。
type chunkUploadStart struct {
	session   *chunkedUploadSession
	completed *model.Resource
}

// 分片使用粘性路由。初始化回执丢失时复用原会话，同时到达的同标识请求只预留一次。
func startChunkUpload(svc *service.Service, candidate *chunkedUploadSession) (chunkUploadStart, error) {
	if candidate.IdempotencyKey == "" {
		return createChunkSession(svc, candidate)
	}
	key := candidate.identity()
	result, err, _ := chunkUploadSessions.starts.Do(key, func() (any, error) {
		chunkUploadSessions.Lock()
		active := chunkUploadSessions.active[key]
		chunkUploadSessions.Unlock()
		if active != nil {
			active.mu.Lock()
			defer active.mu.Unlock()
			if !active.closed && time.Since(active.CreatedAt) < chunkUploadTTL {
				return chunkUploadStart{session: active}, nil
			}
			if !active.closed {
				if err := dropChunkSession(active.ID); err != nil {
					return nil, err
				}
			}
		}
		completed, err := svc.CompletedChunkUpload(candidate.UserID, candidate.IdempotencyKey, candidate.Size)
		if err != nil || completed != nil {
			return chunkUploadStart{completed: completed}, err
		}
		return createChunkSession(svc, candidate)
	})
	if err != nil {
		return chunkUploadStart{}, err
	}
	start := result.(chunkUploadStart)
	if (start.session != nil && start.session.Size != candidate.Size) || (start.completed != nil && start.completed.Size != candidate.Size) {
		return chunkUploadStart{}, service.NewAppError(http.StatusConflict, "上传幂等标识已用于其他文件")
	}
	return start, nil
}

func createChunkSession(svc *service.Service, session *chunkedUploadSession) (chunkUploadStart, error) {
	session.ID, session.CreatedAt = newUploadSessionID(), time.Now()
	expires := session.CreatedAt.Add(chunkUploadTTL)
	if err := svc.ReserveChunkUploadSession(session.UserID, session.ID, session.Size, expires, chunkUploadMaxPerUser); err != nil {
		return chunkUploadStart{}, err
	}
	session.release = func() error { return svc.ReleaseChunkUploadSession(session.UserID, session.ID) }
	dir, err := os.MkdirTemp("", "canvas-chunk-upload-*")
	if err != nil {
		return chunkUploadStart{}, errors.Join(err, session.release())
	}
	session.Dir = dir
	session.ChunkCount = int((session.Size-1)/chunkUploadChunkSize + 1)
	registerChunkSession(session, time.Until(expires))
	return chunkUploadStart{session: session}, nil
}

func RegisterChunkedUploadRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/resources/uploads", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "resources-upload:"+ownerKey, policy.Request.ResourceUploadPerMinute, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, chunkUploadBodyCapJSON)
		var req struct {
			FileName       string `json:"fileName"`
			Kind           string `json:"kind"`
			Size           int64  `json:"size"`
			Width          int    `json:"width"`
			Height         int    `json:"height"`
			DurationMs     int64  `json:"durationMs"`
			IdempotencyKey string `json:"idempotencyKey"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if strings.TrimSpace(req.FileName) == "" || utf8.RuneCountInString(req.FileName) > 255 {
			fail(c, http.StatusBadRequest, fmt.Errorf("文件名不能为空且不能超过 255 个字符"))
			return
		}
		if req.Size <= 0 {
			fail(c, http.StatusBadRequest, fmt.Errorf("文件大小必须大于 0"))
			return
		}
		start, err := startChunkUpload(svc, &chunkedUploadSession{
			UserID: ownerKey, FileName: req.FileName, Kind: req.Kind, Size: req.Size,
			Width: req.Width, Height: req.Height, DurationMs: req.DurationMs,
			IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		})
		if err != nil {
			failService(c, err)
			return
		}
		if start.completed != nil {
			ok(c, gin.H{"resource": start.completed})
			return
		}
		session := start.session
		ok(c, gin.H{"uploadId": session.ID, "chunkSize": chunkUploadChunkSize, "chunkCount": session.ChunkCount})
	})

	r.DELETE("/resources/uploads/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		session := takeChunkSession(c.Param("id"))
		if session == nil || session.UserID != ownerKey {
			fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期"))
			return
		}
		session.mu.Lock()
		defer session.mu.Unlock()
		if session.closed || time.Since(session.CreatedAt) >= chunkUploadTTL {
			if !session.closed {
				if err := dropChunkSession(session.ID); err != nil {
					log.Printf("release expired upload session failed: %v", err)
				}
			}
			fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期"))
			return
		}
		// 释放预留失败时保留会话和到期清理任务，允许客户端再次取消。
		if session.release != nil {
			if err := session.release(); err != nil {
				failService(c, err)
				return
			}
			session.release = nil
		}
		if err := dropChunkSession(session.ID); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"released": true})
	})

	r.PUT("/resources/uploads/:id/chunks/:index", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		session := takeChunkSession(c.Param("id"))
		if session == nil || session.UserID != ownerKey {
			fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期，请重新导入"))
			return
		}
		index, err := strconv.Atoi(c.Param("index"))
		session.mu.Lock()
		defer session.mu.Unlock()
		if session.closed || time.Since(session.CreatedAt) >= chunkUploadTTL {
			fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期，请重新导入"))
			return
		}
		if err != nil || index < 0 || index >= session.ChunkCount {
			fail(c, http.StatusBadRequest, fmt.Errorf("非法的分片序号"))
			return
		}
		expected := session.chunkSizeAt(index)
		if expected <= 0 {
			fail(c, http.StatusBadRequest, fmt.Errorf("非法的分片序号"))
			return
		}
		// 单片限长（期望长度 + 少量余量），超长直接中断，避免内存/磁盘被恶意占用。
		body := http.MaxBytesReader(c.Writer, c.Request.Body, expected+chunkUploadSlackBytes)
		dst, err := os.OpenFile(session.chunkPath(index), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			failService(c, err)
			return
		}
		written, copyErr := io.CopyN(dst, body, expected)
		closeErr := dst.Close()
		var probe [1]byte
		extra, readErr := body.Read(probe[:])
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(session.chunkPath(index))
			fail(c, http.StatusBadRequest, fmt.Errorf("分片 %d 上传不完整，请重试", index))
			return
		}
		if readErr != io.EOF || extra > 0 {
			_ = os.Remove(session.chunkPath(index))
			fail(c, http.StatusBadRequest, fmt.Errorf("分片 %d 超过大小限制", index))
			return
		}
		_ = written
		ok(c, gin.H{"index": index})
	})

	r.POST("/resources/uploads/:id/complete", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		id := c.Param("id")
		session := takeChunkSession(id)
		if session == nil {
			replayChunkCompletion(c, svc, ownerKey)
			return
		}
		if session.UserID != ownerKey {
			fail(c, http.StatusNotFound, fmt.Errorf("上传会话不存在或已过期，请重新导入"))
			return
		}
		session.mu.Lock()
		defer session.mu.Unlock()
		if session.closed || time.Since(session.CreatedAt) >= chunkUploadTTL {
			replayChunkCompletion(c, svc, ownerKey)
			return
		}
		if key := c.GetHeader("X-Idempotency-Key"); key != "" && key != session.IdempotencyKey {
			fail(c, http.StatusConflict, fmt.Errorf("合并请求的幂等标识与上传会话不匹配"))
			return
		}
		if !session.hasAllChunks() {
			fail(c, http.StatusBadRequest, fmt.Errorf("上传文件不完整，请重新导入"))
			return
		}
		mergedPath := filepath.Join(session.Dir, "merged")
		merged, err := os.OpenFile(mergedPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			failService(c, err)
			return
		}
		total := int64(0)
		for i := 0; i < session.ChunkCount; i++ {
			part, openErr := os.Open(session.chunkPath(i))
			if openErr != nil {
				_ = merged.Close()
				failService(c, openErr)
				return
			}
			n, copyErr := io.Copy(merged, part)
			_ = part.Close()
			if copyErr != nil {
				_ = merged.Close()
				failService(c, copyErr)
				return
			}
			total += n
		}
		if closeErr := merged.Close(); closeErr != nil {
			failService(c, closeErr)
			return
		}
		if total != session.Size {
			if err := dropChunkSession(id); err != nil {
				log.Printf("release incomplete upload failed: %v", err)
			}
			fail(c, http.StatusBadRequest, fmt.Errorf("上传文件不完整，请重新导入"))
			return
		}
		fh, err := os.Open(mergedPath)
		if err != nil {
			failService(c, err)
			return
		}
		defer fh.Close()
		resource, svcErr := svc.UploadReservedResourceFile(ownerKey, session.ID, session.FileName, session.Size, session.Kind, session.Width, session.Height, session.DurationMs, fh, session.IdempotencyKey)
		// 写入成功时预留已在同一事务消费。重放合并从原件按幂等标识查询，不保留临时分片。
		if svcErr == nil {
			session.release = nil
		}
		if err := dropChunkSession(id); err != nil {
			log.Printf("release completed upload failed: %v", err)
		}
		if svcErr != nil {
			failService(c, svcErr)
			return
		}
		ok(c, gin.H{"resource": resource})
	})
}
