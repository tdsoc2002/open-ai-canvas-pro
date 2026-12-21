package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestChunkQuotaAllowsLargeFileWithinAccountCapacity(t *testing.T) {
	svc := newResourceTestService(t)
	if err := svc.ReserveChunkUploadSession("user-1", "large", 128<<20, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatalf("chunked upload rejected a large file: %v", err)
	}
}

func TestConfiguredUploadLimitsAreSharedWithChunkReservations(t *testing.T) {
	svc := newResourceTestService(t)
	policy := defaultRuntimePolicy()
	policy.Resource.ResourceUploadMB = 1
	policy.Resource.DailyUploadMB = 1
	policy.Resource.GeneratedFileMB = 1
	data, err := json.Marshal(policy)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.Create(&model.SystemSetting{Key: "runtime_policy", ValueJSON: string(data)}); err != nil {
		t.Fatal(err)
	}
	expires := time.Now().Add(time.Hour)
	for _, size := range []int64{1 << 20, 2 << 20} {
		if _, err := svc.reserveUserUploadQuota("user", size); err == nil {
			t.Fatalf("ordinary accepted %d", size)
		}
		failed := &model.Resource{
			ID: fmt.Sprintf("retry-%d", size), UserID: "user", Kind: "file", Status: model.ResourceStatusFailed,
			Provider: "local", ObjectKey: "retry.txt", MimeType: "text/plain", Size: size,
		}
		if err := svc.repo.CreateResource(failed); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.retryStoredResource("user", failed, "file", "text/plain", size, bytes.NewReader(nil)); err == nil || !strings.Contains(err.Error(), "单个上传文件") {
			t.Fatalf("retry size=%d err=%v", size, err)
		}
		if err := svc.ReserveChunkUploadSession("user", "large", size, expires, 32); err == nil {
			t.Fatalf("chunks accepted %d", size)
		}
	}
	if err := svc.ReserveChunkUploadSession("user", "a", 1<<19, expires, 32); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.reserveUserUploadQuota("user", 1<<19); err == nil {
		t.Fatal("ordinary upload ignored pending chunks")
	}
	if err := svc.ReserveChunkUploadSession("user", "b", 1<<19, expires, 32); err == nil {
		t.Fatal("chunk upload ignored daily limit")
	}
	if err := svc.ReleaseChunkUploadSession("user", "a"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.reserveGeneratedResourceQuota("user", (1<<20)+1); err == nil {
		t.Fatal("generated file limit ignored")
	}
	if _, err := svc.reserveUserUploadQuota("user", (1<<20)-1); err != nil {
		t.Fatal(err)
	}
	if err := svc.ReserveChunkUploadSession("user", "c", 1, expires, 32); err == nil {
		t.Fatal("chunks ignored ordinary upload quota")
	}
}

func TestChunkQuotaReservedUploadConsumesOnce(t *testing.T) {
	svc := newResourceTestService(t)
	if err := svc.ReserveChunkUploadSession("user", "session", 7, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatal(err)
	}
	day := time.Now().UTC().Format("2006-01-02")
	if used, _ := svc.repo.DailyUploadBytes("user", day); used != 7 {
		t.Fatalf("quota before receiving bytes=%d", used)
	}
	resource, err := svc.UploadReservedResourceFile("user", "session", "test.txt", 7, "file", 0, 0, 0, bytes.NewReader([]byte("payload")), "logical-key")
	if err != nil {
		t.Fatal(err)
	}
	if resource.Size != 7 {
		t.Fatalf("size=%d", resource.Size)
	}
	if used, _ := svc.repo.DailyUploadBytes("user", day); used != 7 {
		t.Fatalf("quota after completion=%d", used)
	}
	if err := svc.ReserveChunkUploadSession("user", "retry", 7, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatal(err)
	}
	reused, err := svc.UploadReservedResourceFile("user", "retry", "test.txt", 7, "file", 0, 0, 0, bytes.NewReader([]byte("payload")), "logical-key")
	if err != nil || reused.ID != resource.ID {
		t.Fatalf("retry=%v err=%v", reused, err)
	}
	if used, _ := svc.repo.DailyUploadBytes("user", day); used != 7 {
		t.Fatalf("quota after replay=%d", used)
	}
}

func TestChunkQuotaFailedCompletionReleases(t *testing.T) {
	svc := newResourceTestService(t)
	if err := svc.ReserveChunkUploadSession("user", "failed", 7, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UploadReservedResourceFile("user", "failed", "test.txt", 7, "file", 0, 0, 0, nil); err == nil {
		t.Fatal("nil file accepted")
	}
	if used, _ := svc.repo.DailyUploadBytes("user", time.Now().UTC().Format("2006-01-02")); used != 0 {
		t.Fatalf("failed upload retained quota=%d", used)
	}
}

func TestChunkQuotaRetryRequiresLiveReservation(t *testing.T) {
	svc := newResourceTestService(t)
	failed := &model.Resource{
		ID: "failed", UserID: "user", Kind: "file", Status: model.ResourceStatusFailed,
		Provider: "local", ObjectKey: "users/user/file/retry.txt", MimeType: "text/plain", Size: 7,
		UploadKey: normalizedResourceUploadKey([]string{"retry-key"}),
	}
	if err := svc.repo.CreateResource(failed); err != nil {
		t.Fatal(err)
	}
	retry := func() (*model.Resource, error) {
		return svc.UploadReservedResourceFile("user", "session", "retry.txt", 7, "file", 0, 0, 0, bytes.NewReader([]byte("payload")), "retry-key")
	}
	if _, err := retry(); err == nil || !strings.Contains(err.Error(), "上传会话不存在或已过期") {
		t.Fatalf("retry ignored missing reservation: %v", err)
	}
	if _, err := os.Stat(svc.resourceObjectPath(failed.ObjectKey)); !os.IsNotExist(err) {
		t.Fatalf("unpublished object retained: %v", err)
	}
	if err := svc.ReserveChunkUploadSession("user", "session", 7, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatal(err)
	}
	if resource, err := retry(); err != nil || resource.ID != failed.ID || resource.Status != model.ResourceStatusReady {
		t.Fatalf("reserved retry failed: %+v, %v", resource, err)
	}
	if used, err := svc.repo.DailyUploadBytes("user", time.Now().UTC().Format("2006-01-02")); err != nil || used != 7 {
		t.Fatalf("daily usage after retry=%d err=%v", used, err)
	}
}
