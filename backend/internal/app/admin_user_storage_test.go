package app

import (
	"testing"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func TestAdminUserStorageGrantLifecycleAndAudit(t *testing.T) {
	db := newBulkUserTestDB(t)
	if err := db.AutoMigrate(&model.UserStorageGrant{}); err != nil {
		t.Fatal(err)
	}
	svc := &Service{repo: repository.New(db)}
	admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	member := &model.User{ID: "member", Username: "member", Role: model.UserRoleUser}
	if err := db.Create(member).Error; err != nil {
		t.Fatal(err)
	}
	request := AdminStorageGrantRequest{Bytes: 10 << 30, DurationDays: 30}
	if _, err := svc.AdminGrantUserStorage(member, member.ID, request); err == nil {
		t.Fatal("member was able to grant storage")
	}
	if _, err := svc.AdminGrantUserStorage(admin, member.ID, AdminStorageGrantRequest{Bytes: 123}); err == nil {
		t.Fatal("partial GB grant was accepted")
	}
	grant, err := svc.AdminGrantUserStorage(admin, member.ID, request)
	if err != nil || grant.ExpiresAt == nil || grant.Bytes != request.Bytes {
		t.Fatalf("grant = %+v, err = %v", grant, err)
	}
	if _, err := svc.AdminRevokeUserStorageGrant(admin, grant.ID, RevokeStorageGrantRequest{}); err == nil {
		t.Fatal("revoke without reason succeeded")
	}
	if err := db.Exec(`CREATE TRIGGER reject_audit BEFORE INSERT ON admin_audit_events BEGIN SELECT RAISE(ABORT, 'audit failure'); END`).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AdminGrantUserStorage(admin, member.ID, request); err == nil {
		t.Fatal("grant succeeded without audit")
	}
	revoke := RevokeStorageGrantRequest{Reason: "cancel grant"}
	if _, err := svc.AdminRevokeUserStorageGrant(admin, grant.ID, revoke); err == nil {
		t.Fatal("revoke succeeded without audit")
	}
	grants, err := svc.repo.UserStorageGrants(member.ID, 10)
	if err != nil || len(grants) != 1 || grants[0].ID != grant.ID || grants[0].RevokedAt != nil {
		t.Fatalf("failed writes changed grants: %+v %v", grants, err)
	}
	if err := db.Exec("DROP TRIGGER reject_audit").Error; err != nil {
		t.Fatal(err)
	}
	revoked, err := svc.AdminRevokeUserStorageGrant(admin, grant.ID, revoke)
	if err != nil || revoked.RevokedAt == nil || revoked.RevokeReason != revoke.Reason {
		t.Fatalf("revocation = %+v, err = %v", revoked, err)
	}
}
