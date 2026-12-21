package app

import (
	"bytes"
	"os"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestRetryStoredResourceChecksCapacityBeforeWriting(t *testing.T) {
	svc := newResourceTestService(t)
	failed := &model.Resource{
		ID: "failed", UserID: "user-1", Kind: "image", Status: model.ResourceStatusFailed,
		Provider: "local", ObjectKey: "users/user-1/image/retry.png", MimeType: "image/png", Size: 7,
	}
	if err := svc.repo.CreateResource(failed); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.CreateResource(&model.Resource{
		ID: "full", UserID: failed.UserID, Status: model.ResourceStatusReady, Provider: "local",
		ObjectKey: "existing.png", Size: gigabytes(defaultRuntimePolicy().Resource.StoredFileGB) - failed.Size,
	}); err != nil {
		t.Fatal(err)
	}
	body := bytes.NewReader([]byte("payload"))
	if _, err := svc.retryStoredResource(failed.UserID, failed, failed.Kind, failed.MimeType, failed.Size, body); err == nil {
		t.Fatal("retry exceeded storage limit")
	}
	if _, err := os.Stat(svc.resourceObjectPath(failed.ObjectKey)); !os.IsNotExist(err) || int64(body.Len()) != failed.Size {
		t.Fatalf("retry wrote the object before checking storage: stat=%v remaining=%d", err, body.Len())
	}
}

func TestRetryStoredResourceFinishesVideoPlaybackState(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	svc := newResourceTestService(t)
	failed := &model.Resource{
		ID: "failed-video", UserID: "user-1", Kind: "video", Status: model.ResourceStatusFailed,
		Provider: "local", ObjectKey: "users/user-1/video/retry.mp4", MimeType: "video/mp4", Size: 7,
	}
	if err := svc.repo.CreateResource(failed); err != nil {
		t.Fatal(err)
	}
	resource, err := svc.retryStoredResource(failed.UserID, failed, failed.Kind, failed.MimeType, failed.Size, bytes.NewReader([]byte("payload")))
	if err != nil {
		t.Fatal(err)
	}
	if resource.PlaybackStatus != model.PlaybackStatusNone {
		t.Fatalf("retry left playback status=%q without ffmpeg", resource.PlaybackStatus)
	}
	if pending := svc.pendingStorage[failed.UserID]; pending != 0 {
		t.Fatalf("retry retained %d pending bytes", pending)
	}
}

func TestReserveUserUploadQuotaAllowsLargeFileWithinAccountCapacity(t *testing.T) {
	svc := newResourceTestService(t)
	if _, err := svc.reserveUserUploadQuota("user-1", 128<<20); err != nil {
		t.Fatalf("reserveUserUploadQuota() error = %v", err)
	}
}

func TestReserveUserUploadQuotaAllowsDailyTotalGrowth(t *testing.T) {
	svc := newResourceTestService(t)
	if _, err := svc.reserveUserUploadQuota("user-1", 3<<30); err != nil {
		t.Fatalf("reserveUserUploadQuota() error = %v", err)
	}
}

func TestReleaseUserUploadQuotaRestoresCapacity(t *testing.T) {
	svc := newResourceTestService(t)
	day, err := svc.reserveUserUploadQuota("user-1", 49<<20)
	if err != nil {
		t.Fatal(err)
	}
	svc.releaseUserUploadQuota("user-1", day, 49<<20)
	if _, err := svc.reserveUserUploadQuota("user-1", 49<<20); err != nil {
		t.Fatal(err)
	}
}

func TestCommitUserUploadQuotaKeepsDailyUsageWithoutPendingStorage(t *testing.T) {
	svc := newResourceTestService(t)
	day, err := svc.reserveUserUploadQuota("user-1", 49<<20)
	if err != nil {
		t.Fatal(err)
	}
	svc.commitUserUploadQuota("user-1", 49<<20)
	if svc.pendingStorage["user-1"] != 0 {
		t.Fatalf("pending storage = %d", svc.pendingStorage["user-1"])
	}
	usage, err := svc.repo.DailyUploadBytes("user-1", day)
	if err != nil {
		t.Fatal(err)
	}
	if usage != 49<<20 {
		t.Fatalf("daily usage = %d", usage)
	}
}

func TestReserveUserUploadQuotaRejectsTotalStoredFilesAtLimit(t *testing.T) {
	svc := newResourceTestService(t)
	if err := svc.repo.Create(&model.Resource{ID: "resource-1", UserID: "user-1", Status: model.ResourceStatusReady, Size: gigabytes(defaultRuntimePolicy().Resource.StoredFileGB) - 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.reserveUserUploadQuota("user-1", 1); err == nil || !strings.Contains(err.Error(), "20GB 上限") {
		t.Fatalf("total capacity not enforced: %v", err)
	}
}

func TestAccountFileStorageUsageUsesStoredFilePolicy(t *testing.T) {
	svc := newResourceTestService(t)
	if err := svc.repo.Create(&model.Resource{ID: "resource-1", UserID: "user-1", Status: model.ResourceStatusReady, Provider: "local", ObjectKey: "ready.png", Size: 3 << 20}); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.Create(&model.Resource{ID: "resource-duplicate", UserID: "user-1", Status: model.ResourceStatusReady, Provider: "", ObjectKey: "ready.png", Size: 3 << 20}); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.Create(&model.Resource{ID: "resource-failed", UserID: "user-1", Status: model.ResourceStatusFailed, Provider: "local", ObjectKey: "failed.png", Size: 7 << 20}); err != nil {
		t.Fatal(err)
	}
	if err := svc.repo.Create(&model.Resource{ID: "resource-pending", UserID: "user-1", Status: model.ResourceStatusPending, Provider: "local", ObjectKey: "pending.png", Size: 11 << 20}); err != nil {
		t.Fatal(err)
	}
	usage, err := svc.AccountFileStorageUsage("user-1")
	if err != nil {
		t.Fatal(err)
	}
	if usage.UsedBytes != 3<<20 || usage.TotalBytes != gigabytes(defaultRuntimePolicy().Resource.StoredFileGB) {
		t.Fatalf("AccountFileStorageUsage() = %#v", usage)
	}
}

func TestAccountFileStorageUsageSeparatesActiveChunkReservations(t *testing.T) {
	svc := newResourceTestService(t)
	now := time.Now()
	for _, row := range []model.UploadReservation{
		{ID: "pending", UserID: "owner", Size: 3 << 20, ExpiresAt: now.Add(time.Hour)},
		{ID: "expired", UserID: "owner", Size: 7 << 20, ExpiresAt: now.Add(-time.Minute)},
		{ID: "unrelated", UserID: "other", Size: 9 << 20, ExpiresAt: now.Add(time.Hour)},
	} {
		if err := svc.repo.Create(&row); err != nil {
			t.Fatal(err)
		}
	}
	usage, err := svc.AccountFileStorageUsage("owner")
	if err != nil || usage.UsedBytes != 0 || usage.ReservedBytes != 3<<20 || usage.OverLimit || usage.ReadOnly {
		t.Fatalf("reserved usage = %+v, err = %v", usage, err)
	}
	if _, err := svc.reserveUserUploadQuota("owner", usage.TotalBytes-usage.ReservedBytes); err == nil {
		t.Fatal("ordinary upload ignored a pending reservation")
	}
	if err := svc.ReleaseChunkUploadSession("owner", "pending"); err != nil {
		t.Fatal(err)
	}
	usage, err = svc.AccountFileStorageUsage("owner")
	if err != nil || usage.ReservedBytes != 0 || usage.UsedBytes != 0 {
		t.Fatalf("released usage = %+v, err = %v", usage, err)
	}
}

func TestAdminUserDetailShowsReservationsWithoutStartingGracePeriod(t *testing.T) {
	svc, _, _, _ := creationTestService(t)
	if err := svc.ReserveChunkUploadSession("user", "active", 7, time.Now().Add(time.Hour), 32); err != nil {
		t.Fatal(err)
	}
	size := gigabytes(defaultRuntimePolicy().Resource.StoredFileGB) + 1
	if err := svc.repo.CreateResource(&model.Resource{ID: "full", UserID: "user", Provider: "local", ObjectKey: "full.png", Status: model.ResourceStatusReady, Size: size}); err != nil {
		t.Fatal(err)
	}
	detail, err := svc.AdminUserDetail(&model.User{ID: "admin", Role: model.UserRoleAdmin}, "user")
	if err != nil {
		t.Fatal(err)
	}
	usage := detail.StorageCapacity
	if detail.StoredFileBytes != size || usage.UsedBytes != size || usage.ReservedBytes != 7 || !usage.OverLimit || usage.OverLimitSince != nil {
		t.Fatalf("admin stored=%d capacity=%+v", detail.StoredFileBytes, usage)
	}
	if state, err := svc.repo.UserStorageState("user"); err != nil || (state != nil && state.OverLimitSince != nil) {
		t.Fatalf("admin lookup started grace period: state=%+v err=%v", state, err)
	}
}
