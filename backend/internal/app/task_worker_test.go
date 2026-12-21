package app

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

// 续租必须比"这条任务的执行时限"活得更久：否则父 context 到点时，续租请求会被自己的
// 执行时限取消，失败后被误判成"租约失效"（任务停在 running，租约过期后被别的 worker 重跑）。
func TestTaskLeaseRenewContextSurvivesExecutionDeadline(t *testing.T) {
	parent, cancelParent := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancelParent()
	<-parent.Done()
	if parent.Err() == nil {
		t.Fatal("父 context 应当已到点")
	}

	renew, cancelRenew := taskLeaseRenewContext(parent, time.Now().Add(taskLeaseDuration))
	defer cancelRenew()
	if err := renew.Err(); err != nil {
		t.Fatalf("父 context 到点后，续租 context 不该被取消：%v", err)
	}
	deadline, ok := renew.Deadline()
	if !ok {
		t.Fatal("续租 context 必须保有自己的上限")
	}
	if remaining := time.Until(deadline); remaining <= 0 || remaining > 5*time.Second {
		t.Fatalf("续租上限应当是全新的 5 秒，实际剩余 %v", remaining)
	}

	// 父 context 之后再取消，也不能把已经建好的续租 context 一起取消（worker 退出时
	// 续租请求最多自己超时，而不是被"任务已结束"顺手打断）。
	parent2, cancelParent2 := context.WithCancel(context.Background())
	renew2, cancelRenew2 := taskLeaseRenewContext(parent2, time.Now().Add(taskLeaseDuration))
	defer cancelRenew2()
	cancelParent2()
	if err := renew2.Err(); err != nil {
		t.Fatalf("父 context 取消不该连带取消续租 context：%v", err)
	}
}

func TestTaskLeaseRenewsAfterConnectionTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		expires := time.Now().Add(taskLeaseDuration)
		var recovered time.Time
		done := make(chan struct{})
		parent, cancel := context.WithCancel(context.Background())
		defer cancel()
		calls := 0
		err := maintainTaskLease(parent, expires, done, func(ctx context.Context) error {
			calls++
			if ctx.Err() != nil || parent.Err() != nil {
				t.Fatal("短暂断连不应终止执行者")
			}
			if calls <= 2 {
				<-ctx.Done()
				return fmt.Errorf("连接超时: %w", ctx.Err())
			}
			if calls == 3 {
				recovered = time.Now()
				if !recovered.Before(expires) {
					t.Fatal("未能在有效期内续租")
				}
			}
			if calls > 3 && time.Since(recovered) != time.Duration(calls-3)*taskLeaseInterval {
				t.Fatal("恢复后没有回到常规续租周期")
			}
			if calls == 5 {
				close(done)
			}
			return nil
		})
		if err != nil || calls != 5 {
			t.Fatal(calls, err)
		}
	})
}

func TestTaskLeaseRejectsLateConfirmation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		expires := time.Now().Add(2 * time.Second)
		err := maintainTaskLease(context.Background(), expires, nil, func(context.Context) error {
			time.Sleep(3 * time.Second)
			return nil
		})
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("不应采纳过期后到达的确认: %v", err)
		}
	})
}

func TestTaskLeaseStopsAtLastConfirmedExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		expires := time.Now().Add(taskLeaseDuration)
		calls := 0
		err := maintainTaskLease(context.Background(), expires, nil, func(ctx context.Context) error {
			calls++
			if deadline, ok := ctx.Deadline(); !ok || deadline.After(expires) {
				t.Fatal("续租请求越过已确认的租约")
			}
			<-ctx.Done()
			return ctx.Err()
		})
		if !errors.Is(err, context.DeadlineExceeded) || calls < 2 || !time.Now().Equal(expires) {
			t.Fatalf("续租 %d 次，距上次确认租约过期 %v，错误 %v", calls, time.Until(expires), err)
		}
	})
}

func TestTaskLeaseStopsOnLostOwnershipOrCompletion(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		done := make(chan struct{})
		calls := 0
		renew := func(context.Context) error {
			calls++
			return repository.ErrTaskStateConflict
		}
		err := maintainTaskLease(context.Background(), time.Now().Add(taskLeaseDuration), done, renew)
		if !errors.Is(err, repository.ErrTaskStateConflict) || calls != 1 {
			t.Fatalf("明确失去租约后仍在重试: %d, %v", calls, err)
		}
		close(done)
		err = maintainTaskLease(context.Background(), time.Now().Add(taskLeaseDuration), done, renew)
		if err != nil || calls != 1 {
			t.Fatal("完成后不应续租", calls, err)
		}
	})
}

func TestTaskLeasePostgresRecoversAfterBlockedUpdate(t *testing.T) {
	s, db := newProjectNameConflictPostgresService(t)
	pool, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	if err := db.AutoMigrate(&model.Task{}); err != nil {
		t.Fatal(err)
	}
	task := model.Task{ID: "lease-delay", UserID: "user", Type: "canvas_image", Status: model.TaskStatusQueued}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	// 从常规续租时点开始。首次更新真实阻塞至单次请求超时，释放行锁后由原执行者续租。
	claimed, err := s.repo.ClaimNextTask("original", taskLeaseDuration-taskLeaseInterval)
	if err != nil || claimed == nil {
		t.Fatal("claim failed", err)
	}
	lock := db.Begin()
	defer lock.Rollback()
	if err := lock.Exec("SELECT id FROM tasks WHERE id = ? FOR UPDATE", task.ID).Error; err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	attempts := 0
	err = maintainTaskLease(t.Context(), *claimed.LeaseExpiresAt, done, func(ctx context.Context) error {
		attempts++
		err := s.repo.WithContext(ctx).RenewTaskLease(task.ID, claimed.LeaseOwner, taskLeaseDuration)
		if attempts == 1 {
			if err == nil || !errors.Is(ctx.Err(), context.DeadlineExceeded) {
				t.Fatalf("expected blocked renewal to time out, got %v", err)
			}
			if rollbackErr := lock.Rollback().Error; rollbackErr != nil {
				t.Fatal(rollbackErr)
			}
		} else {
			close(done)
		}
		return err
	})
	if err != nil || attempts != 2 {
		t.Fatalf("renewals = %d, err = %v", attempts, err)
	}
	current, err := s.repo.Task(task.ID)
	if err != nil || current.LeaseOwner != claimed.LeaseOwner || !current.LeaseExpiresAt.After(*claimed.LeaseExpiresAt) || current.Attempts != 1 {
		t.Fatalf("lease was not renewed for original worker: %+v, %v", current, err)
	}
	if other, err := s.repo.ClaimNextTask("other", taskLeaseDuration); err != nil || other != nil {
		t.Fatalf("unexpected second claim: %+v, %v", other, err)
	}
}

func TestTaskDeadlineRenewalAndTerminalFencing(t *testing.T) {
	for _, lost := range []bool{false, true} {
		name := "deadline_with_valid_lease"
		if lost {
			name = "deadline_with_reclaimed_lease"
		}
		t.Run(name, func(t *testing.T) {
			db := newSQLiteTestDB(t)
			if err := db.AutoMigrate(&model.Task{}); err != nil {
				t.Fatal(err)
			}
			repo := repository.New(db)
			if err := db.Create(&model.Task{ID: "deadline-task", UserID: "user", Type: "canvas_text", Status: model.TaskStatusQueued}).Error; err != nil {
				t.Fatal(err)
			}
			task, err := repo.ClaimNextTask("worker-a", time.Minute)
			if err != nil || task == nil {
				t.Fatalf("claim: %v %v", task, err)
			}
			ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
			defer cancel()
			renew, cancelRenew := taskLeaseRenewContext(ctx, *task.LeaseExpiresAt)
			defer cancelRenew()
			if lost {
				if err := db.Model(&model.Task{}).Where("id = ?", task.ID).Update("lease_expires_at", time.Now().Add(-time.Second)).Error; err != nil {
					t.Fatal(err)
				}
				reclaimed, err := repo.ClaimNextTask("worker-b", time.Minute)
				if err != nil || reclaimed == nil {
					t.Fatalf("reclaim: %v %v", reclaimed, err)
				}
			}
			err = repo.WithContext(renew).RenewTaskLease(task.ID, task.LeaseOwner, time.Minute)
			if (err != nil) != lost {
				t.Fatalf("renew lost=%v: %v", lost, err)
			}
			billing, replay := &taskTerminalBillingStub{}, &taskTerminalReplayStub{}
			terminal := newTaskTerminalCoordinatorForTest(repo, billing, replay, &taskTerminalLoggerStub{}, &taskTerminalOutputStub{})
			err = terminal.handleExecutionFailure(task, ctx.Err(), false, false)
			stored, readErr := repo.Task(task.ID)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if lost {
				if !errors.Is(err, repository.ErrTaskStateConflict) || stored.Status != model.TaskStatusRunning || stored.LeaseOwner != "worker-b" {
					t.Fatalf("stale terminal write: %v %#v", err, stored)
				}
				if len(billing.refund)+len(billing.uncertain)+len(replay.statuses) != 0 {
					t.Fatal("stale worker emitted terminal side effects")
				}
			} else {
				if !errors.Is(err, context.DeadlineExceeded) || stored.Status != model.TaskStatusFailed {
					t.Fatalf("deadline not finalized: %v %#v", err, stored)
				}
				next, err := repo.ClaimNextTask("worker-b", time.Minute)
				if err != nil || next != nil {
					t.Fatalf("terminal task reclaimed: %v %v", next, err)
				}
			}
		})
	}
}
