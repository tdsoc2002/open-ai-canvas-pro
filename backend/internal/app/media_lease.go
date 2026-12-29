package app

import (
	"context"
	"io"
	"sync/atomic"
	"time"
)

type mediaProgressKey struct{}

// 只有读到了新的数据才续租。续租失败时停止传输，最终提交仍由数据库核对持有者。
func withMediaLease(parent context.Context, ttl time.Duration, renew func() error) (context.Context, func()) {
	var progressed atomic.Bool
	ctx, cancel := context.WithCancelCause(context.WithValue(parent, mediaProgressKey{}, &progressed))
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(ttl / 3)
		defer ticker.Stop()
		idle := 0
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if !progressed.Swap(false) {
					idle++
					if idle >= 2 {
						cancel(context.DeadlineExceeded)
						return
					}
					continue
				}
				idle = 0
				if err := renew(); err != nil {
					cancel(err)
					return
				}
			}
		}
	}()
	return ctx, func() {
		cancel(nil)
		<-done
	}
}

type mediaReadProgress struct {
	io.Reader
	ctx     context.Context
	counter *atomic.Int64
}

func (r mediaReadProgress) Read(p []byte) (int, error) {
	if err := context.Cause(r.ctx); err != nil {
		return 0, err
	}
	n, err := r.Reader.Read(p)
	if n > 0 {
		markMediaProgress(r.ctx)
		if r.counter != nil {
			r.counter.Add(int64(n))
		}
	}
	return n, err
}

func markMediaProgress(ctx context.Context) {
	if progress, ok := ctx.Value(mediaProgressKey{}).(*atomic.Bool); ok {
		progress.Store(true)
	}
}

type mediaSeekProgress struct {
	mediaReadProgress
	io.Seeker
	at io.ReaderAt
}

func (r mediaSeekProgress) ReadAt(p []byte, off int64) (int, error) {
	if err := context.Cause(r.ctx); err != nil {
		return 0, err
	}
	n, err := r.at.ReadAt(p, off)
	if n > 0 {
		markMediaProgress(r.ctx)
		if r.counter != nil {
			r.counter.Add(int64(n))
		}
	}
	return n, err
}

func trackMediaRead(ctx context.Context, body io.Reader) io.Reader {
	if ctx.Value(mediaProgressKey{}) == nil && ctx.Done() == nil {
		return body
	}
	reader := mediaReadProgress{Reader: body, ctx: ctx}
	if job, ok := ctx.Value(transferContextKey{}).(*mediaTransfer); ok {
		reader.counter = &job.uploaded
	}
	if src, ok := body.(interface {
		io.ReadSeeker
		io.ReaderAt
	}); ok {
		return mediaSeekProgress{reader, src, src}
	}
	return reader
}
