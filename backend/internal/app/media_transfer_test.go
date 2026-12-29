package app

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestMediaTransferIdentityAndCancellation(t *testing.T) {
	s := &Service{}
	s.backgroundWorkers().Start()
	defer s.StopWorker(t.Context())
	var calls atomic.Int64
	run := func(ctx context.Context) (any, error) {
		calls.Add(1)
		<-ctx.Done()
		return nil, ctx.Err()
	}
	id, err := s.StartMediaTransfer("owner", "complete:one", run)
	if err != nil {
		t.Fatal(err)
	}
	defer s.MediaTransferResult("owner", id, true)
	same, err := s.StartMediaTransfer("owner", "complete:one", run)
	if err != nil || same != id {
		t.Fatal("duplicate transfer", err)
	}
	if _, _, err := s.MediaTransferResult("other", id, true); err == nil {
		t.Fatal("cross-owner cancellation accepted")
	}
	if _, done, err := s.MediaTransferResult("owner", id, false); err != nil || done {
		t.Fatal("lost active transfer", err)
	}
	s.MediaTransferResult("owner", id, true)
	select {
	case <-s.transfers.jobs[id].done:
	case <-time.After(time.Second):
		t.Fatal("transfer did not stop")
	}
	if _, done, err := s.MediaTransferResult("owner", id, false); !done || !errors.Is(err, context.Canceled) || calls.Load() != 1 {
		t.Fatal("lost cancellation result", err)
	}
}
