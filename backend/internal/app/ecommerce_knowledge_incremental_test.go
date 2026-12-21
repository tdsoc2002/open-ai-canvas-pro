package app

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

type commerceSyncTransport struct {
	requests int
	license  string
}

func (t *commerceSyncTransport) RoundTrip(*http.Request) (*http.Response, error) {
	t.requests++
	if t.license != "" {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(t.license))}, nil
	}
	return nil, fmt.Errorf("source offline")
}

func setupCommerceSyncSource(t *testing.T) (commerceSourceSpec, *commerceSyncTransport) {
	t.Helper()
	spec := commerceSourceSpec{ID: "incremental-fixture", Name: "Test source", Repository: "test/fixture", Commit: strings.Repeat("a", 40), License: "MIT", Documents: []commerceDocumentSpec{{"guide.md", "photography", "general", ""}}}
	previousSpecs, previousClient := commerceSourceSpecs, commerceHTTPClient
	transport := &commerceSyncTransport{}
	commerceSourceSpecs = []commerceSourceSpec{spec}
	commerceHTTPClient = &http.Client{Transport: transport}
	t.Cleanup(func() { commerceSourceSpecs, commerceHTTPClient = previousSpecs, previousClient })
	return spec, transport
}

func TestEcommerceKnowledgeSyncLicenseFailure(t *testing.T) {
	svc, db, _, _ := creationTestService(t)
	spec, transport := setupCommerceSyncSource(t)
	transport.license = "All rights reserved"
	actor := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	result, err := svc.SyncEcommerceKnowledge(t.Context(), actor)
	if err != nil || result["imported"].(int) != 0 || len(result["failed"].([]string)) != 1 {
		t.Fatalf("unverified source must not be imported: result=%v err=%v", result, err)
	}
	source, err := svc.repo.EcommerceKnowledgeSource("src-" + spec.ID)
	if err != nil {
		t.Fatal(err)
	}
	if source.Status != "license_unverified" || !strings.Contains(source.ErrorMessage, spec.License) || strings.Contains(source.ErrorMessage, "<nil>") {
		t.Errorf("wrong license failure: %s %q", source.Status, source.ErrorMessage)
	}
	if err := db.Exec("CREATE TRIGGER block_license_status BEFORE UPDATE ON ecommerce_knowledge_sources WHEN NEW.status = 'license_unverified' BEGIN SELECT RAISE(ABORT, 'cannot save license status'); END").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SyncEcommerceKnowledge(t.Context(), actor); err == nil || !strings.Contains(err.Error(), "cannot save license status") {
		t.Fatalf("license status persistence failure was not propagated: %v", err)
	}
}

func TestEcommerceCompletedPinnedSyncUsesDatabaseEvidenceOffline(t *testing.T) {
	svc, _, _, _ := creationTestService(t)
	spec, transport := setupCommerceSyncSource(t)
	now := time.Now().UTC()
	source := model.EcommerceKnowledgeSource{ID: "src-" + spec.ID, Name: spec.Name, URL: "https://github.com/test/fixture", Commit: spec.Commit, License: "MIT", LicenseText: "MIT License", Version: commerceSourceImportVersion(spec), Status: "ready", LastSyncedAt: &now}
	if err := svc.repo.UpsertEcommerceKnowledgeSource(&source); err != nil {
		t.Fatal(err)
	}
	entry := commerceEntry(spec, "guide.md", "Source guidance", "photography", "general", "", "Reviewed product photography guidance")
	if err := svc.repo.UpsertEcommerceKnowledgeEntry(&entry); err != nil {
		t.Fatal(err)
	}
	actor := &model.User{ID: "admin", Role: model.UserRoleAdmin}
	result, err := svc.SyncEcommerceKnowledge(context.Background(), actor)
	if err != nil || transport.requests != 0 || result["duplicates"].(int) != 1 || result["imported"].(int) != 0 || len(result["failed"].([]string)) != 0 {
		t.Fatalf("completed source depended on network: result=%v requests=%d err=%v", result, transport.requests, err)
	}
	// An incomplete source must try the network and must not be promoted by an old license.
	source.Status = "partial"
	if err := svc.repo.UpsertEcommerceKnowledgeSource(&source); err != nil {
		t.Fatal(err)
	}
	result, err = svc.SyncEcommerceKnowledge(context.Background(), actor)
	if err != nil || transport.requests == 0 || len(result["failed"].([]string)) != 1 {
		t.Fatalf("incomplete import silently reused: %v %v", result, err)
	}
	sources, err := svc.repo.EcommerceKnowledgeSources()
	if err != nil || len(sources) != 1 || sources[0].Status != "partial" {
		t.Fatalf("failed import lost partial status: %#v %v", sources, err)
	}
}
