package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// 与分片会话一样，作业由接收请求的实例执行。结果只保留到客户端取回所需的短窗口。
type transferContextKey struct{}

type mediaTransfer struct {
	downloaded atomic.Int64
	uploaded   atomic.Int64
	id, owner  string
	key        [32]byte
	done       chan struct{}
	result     any
	err        error
	cancel     context.CancelFunc
}

type mediaTransfers struct {
	sync.Mutex
	jobs map[string]*mediaTransfer
}

func (s *Service) StartMediaTransfer(owner, key string, run func(context.Context) (any, error)) (string, error) {
	if owner == "" || key == "" {
		return "", BadAuthRequest("缺少传输归属或标识")
	}
	queue := &s.transfers
	queue.Lock()
	defer queue.Unlock()
	digest := sha256.Sum256([]byte(key))
	active := 0
	for _, job := range queue.jobs {
		if job.owner != owner {
			continue
		}
		select {
		case <-job.done:
			// 播放地址会过期，已完成的预览再次请求时需重新校验归属并签发。
			if job.err != nil || strings.HasPrefix(key, "preview:") {
				continue
			}
		default:
			active++
		}
		if job.key == digest {
			return job.id, nil
		}
	}
	if active >= 32 {
		return "", RateLimited("同时传输的文件过多，请稍后再试")
	}
	ctx, cancel := context.WithCancel(context.Background())
	job := &mediaTransfer{id: newID(), owner: owner, key: digest, done: make(chan struct{}), cancel: cancel}
	if queue.jobs == nil {
		queue.jobs = make(map[string]*mediaTransfer)
	}
	queue.jobs[job.id] = job
	if !s.runWorkerTask(func() {
		defer func() {
			if recover() != nil {
				job.err = errors.New("文件传输异常中止")
			}
			cancel()
			close(job.done)
			time.AfterFunc(10*time.Minute, func() {
				queue.Lock()
				delete(queue.jobs, job.id)
				queue.Unlock()
			})
		}()
		job.result, job.err = run(context.WithValue(ctx, transferContextKey{}, job))
	}) {
		delete(queue.jobs, job.id)
		cancel()
		return "", NewAppError(503, "服务正在维护，请稍后重试")
	}
	return job.id, nil
}

func (s *Service) MediaTransferResult(owner, id string, cancel bool) (any, bool, error) {
	s.transfers.Lock()
	job := s.transfers.jobs[id]
	s.transfers.Unlock()
	if job == nil || owner == "" || job.owner != owner {
		return nil, false, NotFound("传输记录不存在或已过期")
	}
	if cancel {
		job.cancel()
	}
	select {
	case <-job.done:
		return job.result, true, job.err
	default:
		return map[string]any{"transferId": id, "downloadedBytes": job.downloaded.Load(), "uploadReadBytes": job.uploaded.Load()}, false, nil
	}
}
