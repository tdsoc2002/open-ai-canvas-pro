package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestTeamWorkspaceRoutesWithIndependentSessions(t *testing.T) {
	dir := t.TempDir()
	db, err := database.Open(database.Config{Driver: "sqlite", DSN: filepath.Join(dir, "team.db") + "?_busy_timeout=5000&_journal_mode=WAL"})
	if err != nil {
		t.Fatal(err)
	}
	verifyTeamSessionRoutes(t, db, dir)
}

func TestTeamWorkspaceRoutesPostgres(t *testing.T) {
	dsn := os.Getenv("CANVAS_TEST_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
	}
	admin, err := database.Open(database.Config{Driver: "postgres", DSN: dsn})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := admin.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	schema := fmt.Sprintf("team_workspace_http_%d", time.Now().UnixNano())
	if err := admin.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := admin.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	query := u.Query()
	query.Set("search_path", schema)
	u.RawQuery = query.Encode()
	db, err := database.Open(database.Config{Driver: "postgres", DSN: u.String()})
	if err != nil {
		t.Fatal(err)
	}
	verifyTeamSessionRoutes(t, db, t.TempDir())
}

func verifyTeamSessionRoutes(t *testing.T, db *gorm.DB, dir string) {
	t.Helper()
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err = database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	svc := service.New(repository.New(db), dir)
	ConfigureRuntime(svc)
	t.Cleanup(func() { ConfigureRuntime(nil); svc.Close() })
	router := gin.New()
	api := router.Group("/api")
	RegisterTeamWorkspaceRoutes(api, svc)
	RegisterCanvasShareRoutes(api, svc)
	RegisterUserDataRoutes(api, svc)
	RegisterFeatureAvailabilityRoutes(api, svc)
	cookies := map[string]string{}
	for _, id := range []string{"team-test-owner", "team-test-member", "team-test-stranger"} {
		user := model.User{ID: id, Username: id, DisplayName: "相同昵称", Role: model.UserRoleUser, Status: model.UserStatusActive}
		if id == "team-test-owner" {
			user.Role = model.UserRoleAdmin
		}
		if err = db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		session := model.AuthSession{ID: id, UserID: id, TokenHash: auth.HashToken("team-test-session"), ExpiresAt: time.Now().Add(time.Hour)}
		if err = db.Create(&session).Error; err != nil {
			t.Fatal(err)
		}
		cookies[id] = id + ".team-test-session"
	}
	owner, member, other := "team-test-owner", "team-test-member", "team-test-stranger"
	call := func(user, method, path string, body any, status int, data any) {
		t.Helper()
		var raw string
		if body != nil {
			b, e := json.Marshal(body)
			if e != nil {
				t.Fatal(e)
			}
			raw = string(b)
		}
		rec := profileRequest(router, method, "/api"+path, raw, cookies[user])
		if rec.Code != status {
			t.Fatalf("%s %s as %s: got %d want %d: %s", method, path, user, rec.Code, status, rec.Body.String())
		}
		var envelope struct {
			Code int             `json:"code"`
			Data json.RawMessage `json:"data"`
		}
		if e := json.Unmarshal(rec.Body.Bytes(), &envelope); e != nil {
			t.Fatal(e)
		}
		if (envelope.Code == 0) != (status == 200) {
			t.Fatalf("unexpected envelope: %s", rec.Body.String())
		}
		if data != nil {
			if e := json.Unmarshal(envelope.Data, data); e != nil {
				t.Fatal(e)
			}
		}
	}
	call("", http.MethodGet, "/teams", nil, 401, nil)
	call(owner, "GET", "/teams/credit-overview", nil, 403, nil)
	call(owner, "POST", "/teams", gin.H{"name": "不可创建"}, 403, nil)
	call(member, "PATCH", "/admin/settings/features", gin.H{"teamsEnabled": true}, 403, nil)
	call(owner, "PATCH", "/admin/settings/features", gin.H{"teamsEnabled": true}, 200, nil)
	var team repository.TeamSummary
	call(owner, "POST", "/teams", gin.H{"name": "  协作组  "}, 200, &team)
	if team.Name != "协作组" || team.Role != model.TeamOwner || team.MembershipID == "" {
		t.Fatal(team)
	}
	base := "/teams/" + team.ID
	var candidates []repository.TeamInviteCandidate
	call(owner, "GET", base+"/invite-candidates?q=%E7%9B%B8%E5%90%8C", nil, 200, &candidates)
	if len(candidates) != 2 {
		t.Fatalf("same-name candidates: %+v", candidates)
	}
	call(other, "GET", base+"/members", nil, 403, nil)
	invite := func(target string) repository.TeamInvitationView {
		t.Helper()
		var inv repository.TeamInvitationView
		call(owner, "POST", base+"/invitations", gin.H{"inviteeUserId": target}, 200, &inv)
		return inv
	}
	first := invite(member)
	if duplicate := invite(member); first.ID != duplicate.ID || first.TeamName != team.Name {
		t.Fatalf("duplicate invite %v vs %v", first, duplicate)
	}
	var inbox []repository.TeamInvitationView
	call(member, "GET", "/team-invitations", nil, 200, &inbox)
	if len(inbox) != 1 || inbox[0].ID != first.ID {
		t.Fatal(inbox)
	}
	call(other, "POST", "/team-invitations/"+first.ID+"/accept", nil, 404, nil)
	call(member, "POST", "/team-invitations/"+first.ID+"/reject", nil, 200, nil)
	call(member, "POST", "/team-invitations/"+first.ID+"/accept", nil, 409, nil)
	second := invite(member)
	call(owner, "POST", base+"/invitations/"+second.ID+"/revoke", nil, 200, nil)
	call(member, "POST", "/team-invitations/"+second.ID+"/accept", nil, 409, nil)
	third := invite(member)
	accept := "/team-invitations/" + third.ID + "/accept"
	call(member, "POST", accept, nil, 200, nil)
	call(member, "POST", accept, nil, 200, nil)
	var spaces []repository.TeamSummary
	call(member, "GET", "/teams", nil, 200, &spaces)
	if len(spaces) != 1 || spaces[0].ID != team.ID || spaces[0].Role != model.TeamMember {
		t.Fatal(spaces)
	}
	stale := httptest.NewRequest(http.MethodPost, "/api"+base+"/workspace/skills/example/add", nil)
	stale.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: cookies[member]})
	stale.Header.Set("X-Canvas-Expected-Membership", "former-membership")
	denied := httptest.NewRecorder()
	router.ServeHTTP(denied, stale)
	if denied.Code != http.StatusForbidden {
		t.Fatalf("旧成员身份写入未被拒绝: %d", denied.Code)
	}
	for _, path := range []string{"/style-profiles", "/characters", "/voice-profiles", "/tools?type=motion", "/skills/added"} {
		call(member, "GET", base+"/workspace"+path, nil, 200, nil)
		call(other, "GET", base+"/workspace"+path, nil, 403, nil)
	}
	for _, path := range []string{"/canvas-projects/p/import/libtv", "/canvas-projects/p/import/tapnow", "/tasks/t/cancel"} {
		call(other, "POST", base+"/workspace"+path, gin.H{}, 403, nil)
	}
	call(member, "GET", base+"/workspace/tasks/t/logs", nil, 403, nil)
	call(member, "POST", base+"/invitations", gin.H{"inviteeUserId": other}, 403, nil)
	if _, err := repository.New(db).AdjustCredits(owner, owner, 10_000_000, "测试团队转入"); err != nil {
		t.Fatal(err)
	}
	fund := gin.H{"amountMicrocredits": 8_000_000, "idempotencyKey": "team-fund"}
	call(owner, "POST", base+"/wallet/fund", fund, 200, nil)
	call(owner, "POST", base+"/wallet/fund", fund, 200, nil)
	allocate := gin.H{"amountMicrocredits": 3_000_000, "idempotencyKey": "assign-member"}
	allocatePath := base + "/members/" + spaces[0].MembershipID + "/allocate"
	call(member, "POST", allocatePath, allocate, 403, nil)
	call(owner, "POST", allocatePath, allocate, 200, nil)
	call(owner, "GET", base+"/consumption?view=members", nil, 200, nil)
	call(member, "GET", base+"/consumption?view=cards&canvasIds=a&canvasIds=b", nil, 200, nil)
	call(member, "GET", base+"/consumption/export.csv?view=orders&userId="+owner, nil, 403, nil)
	call(other, "GET", base+"/consumption?view=orders", nil, 403, nil)
	call(owner, "GET", base+"/consumption?view=orders&from=2026-02-30&to=2026-03-10", nil, 400, nil)
	export := profileRequest(router, http.MethodGet, "/api"+base+"/consumption/export.csv?view=orders", "", cookies[owner])
	if export.Code != 200 || !strings.HasPrefix(export.Header().Get("Content-Type"), "text/csv") || !strings.Contains(export.Body.String(), "实扣积分") {
		t.Fatal(export.Code, export.Body.String())
	}
	var memberWallet repository.TeamWalletView
	call(member, "GET", base+"/wallet", nil, 200, &memberWallet)
	if memberWallet.Pool != nil || len(memberWallet.Members) != 0 || memberWallet.MyAccount.AvailableMicrocredits != 3_000_000 {
		t.Fatalf("member wallet: %+v", memberWallet)
	}
	source := model.Asset{ID: "member-script-source", UserID: member, Kind: "text", Title: "分镜设定", Status: model.AssetVersionStatusDraft, PayloadJSON: `{"data":{"content":"图书馆。内景。"}}`}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	var publication service.PublishTeamAssetsResult
	call(member, "POST", base+"/asset-publications", gin.H{"assetIds": []string{source.ID}, "idempotencyKey": "share-script"}, 200, &publication)
	if len(publication.Results) != 1 || publication.Results[0].Asset == nil {
		t.Fatalf("publish result: %+v", publication)
	}
	shared := publication.Results[0].Asset
	workspace := base + "/workspace"
	call(other, "GET", workspace+"/assets/"+shared.ID, nil, 403, nil)
	call(member, "GET", "/assets/"+shared.ID, nil, 404, nil)
	canvasPath := workspace + "/canvas-projects/shared-story"
	call(owner, "PATCH", canvasPath+"/operations", gin.H{"mutationId": "create", "operations": []gin.H{{"type": "create_canvas", "id": "shared-story", "patch": gin.H{"title": "第一稿"}}}}, 200, nil)
	call(other, "GET", canvasPath, nil, 403, nil)
	call(member, "GET", "/canvas-projects/shared-story", nil, 404, nil)
	save := gin.H{"mutationId": "connect", "operations": []gin.H{
		{"type": "create_node", "node": gin.H{"id": "note", "type": "text", "metadata": gin.H{"assetId": shared.ID, "content": "剧本摘要"}}},
		{"type": "create_node", "node": gin.H{"id": "end", "type": "text", "metadata": gin.H{"content": "结尾"}}},
		{"type": "create_connection", "connection": gin.H{"id": "link", "fromNodeId": "note", "toNodeId": "end"}},
	}}
	call(member, "PATCH", canvasPath+"/operations", save, 200, nil)
	call(member, "POST", workspace+"/agent/runs/lookup", gin.H{"idempotencyKey": "missing-agent-run"}, 404, nil)
	call(other, "POST", workspace+"/agent/runs/lookup", gin.H{"idempotencyKey": "missing-agent-run"}, 403, nil)
	var link struct{ Share service.CanvasShareStatus }
	call(member, "POST", canvasPath+"/share", gin.H{"expiresDays": 7}, 403, nil)
	call(owner, "POST", canvasPath+"/share", gin.H{"expiresDays": 7}, 200, &link)
	if !link.Share.Enabled || link.Share.Token == "" || link.Share.ExpiresAt == nil {
		t.Fatal("团队分享链接未生效")
	}
	sharedPath := "/public/canvas-shares/" + link.Share.Token
	call("", "GET", sharedPath, nil, 404, nil)
	call(other, "GET", sharedPath, nil, 404, nil)
	call(member, "GET", sharedPath, nil, 200, nil)
	call(member, "DELETE", canvasPath+"/share", nil, 403, nil)
	call(owner, "DELETE", canvasPath+"/share", nil, 200, nil)
	call(member, "GET", sharedPath, nil, 404, nil)
	call(owner, "POST", canvasPath+"/share", gin.H{"expiresDays": 30}, 200, &link)
	call(member, "GET", sharedPath, nil, 404, nil)
	sharedPath = "/public/canvas-shares/" + link.Share.Token
	call(member, "GET", sharedPath, nil, 200, nil)
	var folderResult struct{ Folder model.CanvasFolder }
	call(member, "POST", workspace+"/canvas-folders", gin.H{"name": "团队分镜"}, 200, &folderResult)
	move := gin.H{"folderId": folderResult.Folder.ID, "canvasIds": []string{"shared-story"}}
	call(other, "POST", workspace+"/canvas-folders/move", move, 403, nil)
	call(member, "POST", "/canvas-folders/move", move, 404, nil)
	call(member, "POST", workspace+"/canvas-folders/move", move, 200, nil)
	var folderPage service.CanvasLibraryPage
	call(owner, "GET", workspace+"/canvas-projects?page=1&folderId="+folderResult.Folder.ID, nil, 200, &folderPage)
	if len(folderPage.Projects) != 1 || folderPage.Projects[0].ID != "shared-story" {
		t.Fatalf("unexpected shared folder page: %+v", folderPage)
	}
	verifyTeamCostRoutes(t, db, router, call, team.ID, owner, member, spaces[0].MembershipID, folderResult.Folder.ID, cookies[owner])
	verifyWorkspaceAssetLifecycle(t, db, call, team.ID, owner, member, source.ID)
	call(other, "GET", workspace+"/tasks", nil, 403, nil)
	call(owner, "POST", base+"/leave", nil, 409, nil)
	call(owner, "DELETE", base+"/members/"+spaces[0].MembershipID, nil, 200, nil)
	call(member, "PATCH", canvasPath+"/operations", save, 403, nil)
	call(member, "GET", canvasPath, nil, 403, nil)
	call(member, "GET", sharedPath, nil, 404, nil)
	call(member, "GET", workspace+"/assets/"+shared.ID, nil, 403, nil)
	call(member, "GET", workspace+"/tasks/foreign/text-events", nil, 403, nil)
	call(member, "GET", base+"/consumption/export.xlsx", nil, 403, nil)
	var history struct{ Groups []repository.TeamCostGroup }
	call(owner, "GET", base+"/consumption?view=members", nil, 200, &history)
	if len(history.Groups) != 1 || !strings.Contains(history.Groups[0].Member, "已离队") || history.Groups[0].Charged != 640001 {
		t.Fatalf("离队后账单丢失: %+v", history)
	}
	var ownerWallet repository.TeamWalletView
	call(owner, "GET", base+"/wallet", nil, 200, &ownerWallet)
	if ownerWallet.Pool == nil || ownerWallet.Pool.AvailableMicrocredits != 8_000_000 {
		t.Fatalf("exit did not return member funds: %+v", ownerWallet)
	}
	if err := db.Delete(&source).Error; err != nil {
		t.Fatal(err)
	}
	var retained struct {
		Asset struct {
			Data             struct{ Content string }
			PrimaryVersionID string
		}
	}
	call(owner, "GET", workspace+"/assets/"+shared.ID, nil, 200, &retained)
	if retained.Asset.Data.Content != "图书馆。内景。" || retained.Asset.PrimaryVersionID != shared.PrimaryVersionID {
		t.Fatalf("team lost its copy: %+v", retained)
	}
	var fetched struct {
		Project struct {
			Nodes       []gin.H
			Connections []struct{ FromNodeID, ToNodeID string }
		}
	}
	call(owner, "GET", canvasPath, nil, 200, &fetched)
	if len(fetched.Project.Nodes) != 2 || len(fetched.Project.Connections) != 1 || fetched.Project.Connections[0].ToNodeID != "end" {
		t.Fatal(fetched)
	}
	invExpired := invite(member)
	if err = db.Model(&model.TeamInvitation{}).Where("id = ?", invExpired.ID).Update("expires_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	call(member, "POST", "/team-invitations/"+invExpired.ID+"/accept", nil, 409, nil)
	invRace := invite(member)
	out := make(chan int, 2)
	for _, path := range []string{"/team-invitations/" + invRace.ID + "/accept", base + "/invitations/" + invRace.ID + "/revoke"} {
		who := member
		if strings.HasSuffix(path, "/revoke") {
			who = owner
		}
		go func() { resp := profileRequest(router, "POST", "/api"+path, "", cookies[who]); out <- resp.Code }()
	}
	a, b := <-out, <-out
	if !((a == 200 && b == 409) || (b == 200 && a == 409)) {
		t.Fatalf("accept/revoke outcomes = %d,%d", a, b)
	}
	verifyCompanyCreditScopes(t, call, db, owner, other, member)
	if _, err := repository.New(db).AdjustCredits(owner, owner, 1000, "组织权限测试"); err != nil {
		t.Fatal(err)
	}
	verifyOrganizationManagement(t, call, db, owner, member, other)
}

func verifyTeamCostRoutes(t *testing.T, db *gorm.DB, router *gin.Engine, call func(string, string, string, any, int, any), teamID, owner, member, membershipID, folderID, cookie string) {
	t.Helper()
	created := time.Date(2026, 11, 30, 15, 59, 59, 0, time.UTC)
	settled := created.Add(time.Second)
	o := model.BillingOrder{ID: "dec-order", IdempotencyKey: "dec-key", TeamID: teamID, UserID: member, MembershipID: membershipID,
		TaskID: "test-shot-task", Model: "图像模型", Capability: "image", AmountMicrocredits: 1000000, ActualAmountMicrocredits: 640001,
		RefundedAmountMicrocredits: 359999, Status: model.BillingStatusSettled, CreatedAt: created, SettledAt: &settled,
		TeamCostAttribution: model.TeamCostAttribution{TeamSource: "canvas", TeamCanvasID: "shared-story", TeamCanvasTitle: "第一稿", TeamShotID: "code:S01", TeamShotTitle: "S01", TeamNodeID: "note"}}
	if err := db.Create(&o).Error; err != nil {
		t.Fatal(err)
	}
	base := "/teams/" + teamID + "/consumption"
	filter := "&from=2026-12-01&to=2026-12-31&folderId=" + folderID
	for _, view := range []string{"members", "matrix", "folders", "days", "models", "canvases", "shots", "orders", "cards&canvasIds=shared-story"} {
		var report struct {
			Groups []repository.TeamCostGroup
			Orders []repository.TeamCostOrder
		}
		call(owner, "GET", base+"?view="+view+filter, nil, 200, &report)
		if view == "orders" {
			if len(report.Orders) != 1 || report.Orders[0].Charged != 640001 || !report.Orders[0].CanvasAvailable {
				t.Fatal(report.Orders)
			}
		} else if len(report.Groups) != 1 || report.Groups[0].Charged != 640001 || (view == "days" && report.Groups[0].Day != "2026-12-01") {
			t.Fatalf("%s 查询错误: %+v", view, report)
		}
	}
	var november struct{ Groups []repository.TeamCostGroup }
	call(member, "GET", base+"?view=days&timeBasis=created&from=2026-11-30&to=2026-11-30", nil, 200, &november)
	if len(november.Groups) != 1 || november.Groups[0].Day != "2026-11-30" {
		t.Fatal(november)
	}
	call(member, "GET", base+"/export.xlsx?userId="+owner, nil, 403, nil)
	call(owner, "GET", base+"?view=orders&spaceId=unrelated&includeGroups=true", nil, 403, nil)
	file := profileRequest(router, http.MethodGet, "/api"+base+"/export.xlsx?canvasId=shared-story"+filter, "", cookie)
	if file.Code != 200 || file.Header().Get("Content-Type") != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || !strings.HasPrefix(file.Body.String(), "PK") {
		t.Fatalf("Excel 导出失败: %d", file.Code)
	}
}

func verifyWorkspaceAssetLifecycle(t *testing.T, db *gorm.DB, call func(string, string, string, any, int, any), teamID, owner, member, personalID string) {
	t.Helper()
	base := "/teams/" + teamID + "/workspace"
	put := func(actor, id, status string, want int) {
		t.Helper()
		call(actor, "PUT", base+"/assets/"+id, gin.H{"asset": gin.H{"id": id, "kind": "text", "title": "参考剧本", "coverUrl": "", "tags": []string{}, "data": gin.H{"content": "开场"}, "status": status}}, want, nil)
	}
	const id = "member-text-asset"
	put(member, id, "confirmed", 200)
	put(owner, id, "confirmed", 200)
	asset, err := repository.New(db).AssetForUser(model.TeamContentKey(teamID), id)
	if err != nil || asset.CreatedBy != member {
		t.Fatalf("missing contributor: %+v, %v", asset, err)
	}
	put(owner, "owned-by-owner", "confirmed", 200)
	put(member, "owned-by-owner", "archived", 403)
	call(member, "PATCH", base+"/assets/status", gin.H{"ids": []string{id, "owned-by-owner"}, "status": "archived"}, 403, nil)
	call(member, "PATCH", base+"/assets/status", gin.H{"ids": []string{id}, "status": "archived"}, 200, nil)
	var trash struct{ ArchivableIDs []string }
	call(member, "GET", base+"/assets?page=1&status=archived", nil, 200, &trash)
	if len(trash.ArchivableIDs) != 1 || trash.ArchivableIDs[0] != id {
		t.Fatal("贡献者应能还原自己的素材")
	}
	call(member, "PATCH", base+"/assets/status", gin.H{"ids": []string{id}, "status": "confirmed"}, 200, nil)
	board := base + "/canvas-projects/text-board"
	ops := func(key string, want int, operations ...gin.H) {
		t.Helper()
		call(member, "PATCH", board+"/operations", gin.H{"mutationId": key, "operations": operations}, want, nil)
	}
	node := func(nodeID, assetID string) gin.H {
		return gin.H{"type": "create_node", "node": gin.H{"id": nodeID, "type": "text", "metadata": gin.H{"assetId": assetID, "content": "开场"}}}
	}
	ops("foreign-project", 400, gin.H{"type": "create_canvas", "patch": gin.H{"projectId": "personal"}})
	ops("create-text", 200, gin.H{"type": "create_canvas", "patch": gin.H{"title": "引用"}}, node("existing", id))
	ops("foreign-asset", 400, node("foreign", personalID))
	conversation := base + "/creation-conversations/scene/sync"
	message := gin.H{"id": "message", "role": "user", "createdAt": time.Now().UTC().Format(time.RFC3339Nano), "content": "剧本", "references": []gin.H{{"assetId": id}}}
	call(member, "POST", conversation, gin.H{"metadata": gin.H{"title": "创作历史"}, "messages": []gin.H{{"id": "message", "data": message}}}, 200, nil)
	put(member, id, "archived", 200)
	call(member, "DELETE", base+"/assets/"+id, nil, 403, nil)
	call(owner, "DELETE", base+"/assets/"+id, nil, 409, nil)
	ops("edit-existing", 200, gin.H{"type": "patch_node", "id": "existing", "before": gin.H{"metadata.content": "开场"}, "patch": gin.H{"metadata.content": "改稿"}})
	ops("new-archived-binding", 409, node("new", id))
	if err := db.Create(&model.CanvasSnapshot{ID: "retained-binding", CanvasID: "text-board", UserID: model.TeamContentKey(teamID), Revision: 2, PayloadJSON: `{"nodes":[{"metadata":{"assetId":"member-text-asset"}}]}`}).Error; err != nil {
		t.Fatal(err)
	}
	ops("unbind", 200, gin.H{"type": "patch_node", "id": "existing", "before": gin.H{"metadata.assetId": id}, "patch": gin.H{"metadata.assetId": nil}})
	call(owner, "DELETE", base+"/assets/"+id, nil, 409, nil)
	call(owner, "DELETE", board, nil, 200, nil)
	call(owner, "DELETE", base+"/assets/"+id, nil, 409, nil)
	call(member, "POST", conversation, gin.H{"delete": true}, 200, nil)
	call(owner, "DELETE", base+"/assets/"+id, nil, 200, nil)
}

func verifyOrganizationManagement(t *testing.T, call func(string, string, string, any, int, any), db *gorm.DB, owner, creator, other string) {
	t.Helper()
	var org, group, employee, successor repository.TeamSummary
	call(owner, "POST", "/teams", gin.H{"name": "影视公司"}, 200, &org)
	// 旧独立团队无需升级即可授权建队、管理预算和交接负责人。
	if err := db.Model(&model.Team{}).Where("id = ?", org.ID).Update("type", model.SpaceIndependent).Error; err != nil {
		t.Fatal(err)
	}
	base := "/teams/" + org.ID
	type inviteLink struct {
		ID, Code, TeamID string
		Unreadable       bool
		ExpiresAt        time.Time
		Expired          bool
		RevokedAt        time.Time
	}
	type invitePage struct {
		Links                 []inviteLink
		Total, Page, PageSize int
	}
	var issued inviteLink
	checkInvites := func(want ...inviteLink) {
		t.Helper()
		var result invitePage
		call(owner, "GET", base+"/invite-code", nil, 200, &result)
		links := result.Links
		if result.Page != 1 || result.PageSize != 3 || result.Total != len(want) || links == nil || len(links) != len(want) {
			t.Fatalf("邀请分页异常：第 %d 页，每页 %d 条，共 %d 条，返回 %d 条，预期 %d 条", result.Page, result.PageSize, result.Total, len(links), len(want))
		}
		seenInactive := false
		for _, link := range links {
			if link.Expired || !link.RevokedAt.IsZero() {
				seenInactive = true
			} else if seenInactive {
				t.Fatal("有效邀请应排在已过期和已停用邀请之前")
			}
		}
		for _, expected := range want {
			found := false
			for _, link := range links {
				if link.ID == expected.ID && link.TeamID == org.ID && link.Code == expected.Code && link.Expired == expected.Expired &&
					link.RevokedAt.IsZero() == expected.RevokedAt.IsZero() && !link.ExpiresAt.IsZero() {
					found = true
				}
			}
			if !found {
				t.Fatal("重开邀请列表后无法找回原邀请")
			}
		}
	}
	checkInvites()
	call(owner, "GET", base+"/invite-code?page=0", nil, 400, nil)
	call(owner, "GET", base+"/invite-code?pageSize=101", nil, 400, nil)
	call(owner, "POST", base+"/invite-code", gin.H{"days": 0}, 400, nil)
	call(owner, "POST", base+"/invite-code", gin.H{"days": 1}, 200, &issued)
	checkInvites(issued)
	if err := db.Model(&model.TeamInviteCode{}).Where("team_id = ?", org.ID).Update("expires_at", time.Now().Add(-time.Hour)).Error; err != nil {
		t.Fatal(err)
	}
	expired := issued
	expired.Expired = true
	call(creator, "POST", "/team-codes/preview", gin.H{"code": expired.Code}, 404, nil)
	call(creator, "POST", "/team-codes/join", gin.H{"code": expired.Code}, 404, nil)
	checkInvites(expired)
	call(owner, "POST", base+"/invite-code", gin.H{"days": 1}, 200, &issued)
	previous := issued
	call(owner, "POST", base+"/invite-code", gin.H{"days": 7}, 200, &issued)
	if issued.ID == "" || issued.ID == previous.ID || len(issued.Code) != 16 || issued.Code == previous.Code {
		t.Fatal("新增邀请应生成独立的 ID 和邀请码")
	}
	var stored model.TeamInviteCode
	if err := db.Where("id = ?", issued.ID).Take(&stored).Error; err != nil || stored.CodeCipher == "" || stored.CodeCipher == issued.Code {
		t.Fatal("未加密保存邀请码", err)
	}
	checkInvites(previous, issued, expired)
	if err := db.Model(&model.TeamInviteCode{}).Where("id = ?", stored.ID).Update("code_cipher", "damaged").Error; err != nil {
		t.Fatal(err)
	}
	var damaged invitePage
	call(owner, "GET", base+"/invite-code", nil, 200, &damaged)
	seenDamaged, seenReadable := false, false
	for _, item := range damaged.Links {
		if item.ID == stored.ID {
			seenDamaged = item.Unreadable && item.Code == ""
		}
		if item.ID == previous.ID {
			seenReadable = !item.Unreadable && item.Code == previous.Code
		}
	}
	if damaged.Total != 3 || !seenDamaged || !seenReadable {
		t.Fatal("损坏的邀请码应单独标记，不影响其他邀请")
	}
	if err := db.Model(&stored).Update("code_cipher", stored.CodeCipher).Error; err != nil {
		t.Fatal(err)
	}
	var secondPage invitePage
	call(owner, "GET", base+"/invite-code?page=2&pageSize=2", nil, 200, &secondPage)
	if secondPage.Total != 3 || secondPage.Page != 2 || secondPage.PageSize != 2 || len(secondPage.Links) != 1 || secondPage.Links[0].ID != expired.ID {
		t.Fatal("邀请第二页应只包含已过期的记录")
	}
	call(creator, "POST", "/team-codes/preview", gin.H{"code": previous.Code}, 200, nil)
	call(owner, "DELETE", base+"/invite-code/"+previous.ID, nil, 200, nil)
	previous.RevokedAt = time.Now()
	call(owner, "DELETE", base+"/invite-code/"+previous.ID, nil, 404, nil)
	call(creator, "POST", "/team-codes/preview", gin.H{"code": previous.Code}, 404, nil)
	call(creator, "POST", "/team-codes/join", gin.H{"code": previous.Code}, 404, nil)
	checkInvites(issued, expired, previous)
	orgLink := issued
	code := gin.H{"code": issued.Code}
	call(creator, "POST", "/team-codes/preview", code, 200, nil)
	call(creator, "GET", base+"/workspace/assets", nil, 403, nil)
	call(creator, "POST", "/team-codes/join", code, 200, nil)
	call(creator, "POST", "/team-codes/join", code, 409, nil)
	call(creator, "GET", base+"/invite-code", nil, 403, nil)
	call(creator, "DELETE", base+"/invite-code/"+orgLink.ID, nil, 403, nil)
	call(creator, "GET", base, nil, 200, &employee)
	permissions := base + "/members/" + employee.MembershipID + "/permissions"
	call(creator, "POST", base+"/groups", gin.H{"name": "未授权"}, 403, nil)
	call(owner, "POST", permissions, gin.H{"action": "grant"}, 200, nil)
	call(creator, "POST", base+"/groups", gin.H{"name": "跨账号指派", "leaderUserId": other}, 403, nil)
	call(creator, "POST", base+"/groups", gin.H{"name": "剪辑组"}, 200, &group)
	if group.CreatedBy != creator || group.OwnerUserID != "" || group.Role != model.TeamLeader || group.ParentID != org.ID {
		t.Fatalf("unexpected child: %+v", group)
	}
	child := "/teams/" + group.ID
	call(owner, "GET", child+"/workspace/assets", nil, 403, nil)
	call(owner, "GET", child+"/members", nil, 200, nil)
	call(owner, "GET", child+"/budget", nil, 200, nil)
	call(creator, "POST", child+"/wallet/fund", gin.H{"idempotencyKey": "forbidden", "amountMicrocredits": 1}, 403, nil)
	call(creator, "POST", base+"/leave", nil, 409, nil)
	call(creator, "POST", child+"/invite-code", gin.H{"days": 1}, 200, &issued)
	childCode := gin.H{"code": issued.Code}
	call(other, "POST", "/team-codes/join", childCode, 403, nil)
	call(other, "POST", "/team-codes/join", code, 200, nil)
	call(other, "POST", "/team-codes/join", childCode, 200, nil)
	call(other, "GET", child, nil, 200, &successor)
	move := func(actor, path, key string, amount int64, status int) {
		t.Helper()
		call(actor, "POST", path, gin.H{"idempotencyKey": key, "amountMicrocredits": amount}, status, nil)
	}
	var foreign, managed repository.TeamSummary
	call(other, "POST", "/teams", gin.H{"name": "外部组织"}, 200, &foreign)
	call(owner, "POST", base+"/groups", gin.H{"name": "代建", "leaderUserId": creator}, 200, &managed)
	if managed.MembershipID != "" || managed.Role != "" || managed.CreatedBy != owner {
		t.Fatal("代建者获得了团队身份", managed)
	}
	call(owner, "GET", "/teams/"+managed.ID+"/workspace/assets", nil, 403, nil)
	call(other, "GET", child+"/budget", nil, 403, nil)
	call(other, "GET", base+"/groups", nil, 403, nil)
	call(other, "GET", child+"/consumption?view=orders&userId="+creator, nil, 403, nil)
	call(owner, "GET", base+"/consumption?view=orders&includeGroups=true&spaceId="+foreign.ID, nil, 403, nil)
	move(owner, base+"/wallet/fund", "seed", 1000, 200)
	move(owner, child+"/wallet/fund", "budget", 800, 200)
	move(owner, child+"/wallet/fund", "budget", 800, 200)
	move(owner, child+"/wallet/fund", "budget", 600, 409)
	var companyGroups []repository.CompanyGroup
	call(owner, "GET", base+"/groups", nil, 200, &companyGroups)
	if len(companyGroups) != 2 {
		t.Fatalf("unexpected company groups: %+v", companyGroups)
	}
	for _, g := range companyGroups {
		if g.ParentID != org.ID || g.LeaderName == "" || g.PoolAvailableMicrocredits == nil {
			t.Fatalf("missing group details: %+v", g)
		}
		switch g.ID {
		case group.ID:
			if g.MemberCount != 2 || *g.PoolAvailableMicrocredits != 800 {
				t.Fatalf("invalid group totals: %+v", g)
			}
		case managed.ID:
			if g.MemberCount != 1 || *g.PoolAvailableMicrocredits != 0 {
				t.Fatalf("invalid delegated group totals: %+v", g)
			}
		default:
			t.Fatalf("unexpected group: %s", g.ID)
		}
	}
	move(creator, child+"/members/"+foreign.MembershipID+"/allocate", "cross", 1, 403)
	move(other, child+"/wallet/withdraw", "foreign", 10, 403)
	allocate := child + "/members/" + successor.MembershipID + "/allocate"
	move(creator, allocate, "grant", 400, 200)
	move(creator, allocate, "overspend", 401, 409)
	move(creator, child+"/members/"+group.MembershipID+"/allocate", "self", 100, 200)
	call(owner, "POST", child+"/members/"+foreign.MembershipID+"/permissions", gin.H{"action": "leader"}, 404, nil)
	call(creator, "POST", child+"/invitations", gin.H{"inviteeUserId": owner}, 200, nil)
	handover := child + "/members/" + successor.MembershipID + "/permissions"
	call(creator, "POST", handover, gin.H{"action": "leader"}, 403, nil)
	call(owner, "POST", handover, gin.H{"action": "leader"}, 200, nil)
	move(creator, allocate, "grant", 400, 403)
	move(creator, allocate, "old", 5, 403)
	move(other, allocate, "new", 50, 200)
	move(owner, child+"/wallet/withdraw", "return", 50, 200)
	call(creator, "GET", child+"/invitations", nil, 403, nil)
	call(creator, "GET", child+"/consumption?view=members&userId="+other, nil, 403, nil)
	var old, newWallet repository.TeamWalletView
	call(creator, "GET", child+"/wallet", nil, 200, &old)
	call(other, "GET", child+"/wallet", nil, 200, &newWallet)
	if old.Pool != nil || len(old.Members) != 0 || old.MyAccount.AvailableMicrocredits != 100 || newWallet.MyAccount.AvailableMicrocredits != 450 || len(newWallet.Members) != 2 || newWallet.PoolAvailableMicrocredits != 200 {
		t.Fatalf("交接后账户或可见性异常: %+v %+v", old, newWallet)
	}
	var replacement repository.TeamInvitationView
	call(other, "POST", child+"/invitations", gin.H{"inviteeUserId": owner}, 200, &replacement)
	if replacement.InviterUserID != other {
		t.Fatal("交接后新负责人发出的邀请仍指向旧负责人")
	}
	call(owner, "POST", "/team-invitations/"+replacement.ID+"/accept", nil, 200, nil)
	var delegated repository.TeamSummary
	call(owner, "POST", "/team-codes/preview", childCode, 404, nil)
	call(creator, "POST", base+"/leave", nil, 409, nil)
	call(creator, "GET", child+"/wallet", nil, 200, nil)
	call(owner, "POST", "/teams/"+managed.ID+"/invitations", gin.H{"inviteeUserId": other}, 200, &replacement)
	call(other, "POST", "/team-invitations/"+replacement.ID+"/accept", nil, 200, nil)
	call(other, "GET", "/teams/"+managed.ID, nil, 200, &delegated)
	call(creator, "POST", "/teams/"+managed.ID+"/invite-code", gin.H{"days": 1}, 200, &issued)
	leaderCode := gin.H{"code": issued.Code}
	call(owner, "DELETE", base+"/invite-code/"+issued.ID, nil, 404, nil)
	call(owner, "DELETE", base+"/invite-code/"+orgLink.ID, nil, 200, nil)
	orgLink.RevokedAt = time.Now()
	checkInvites(expired, previous, orgLink)
	call(owner, "POST", permissions, gin.H{"action": "promote"}, 200, nil)
	call(creator, "GET", child+"/budget", nil, 403, nil)
	move(creator, child+"/wallet/fund", "admin", 1, 403)
	move(creator, allocate, "admin-allocate", 1, 403)
	call(creator, "GET", base+"/consumption?includeGroups=true&view=orders", nil, 403, nil)
	var adminGroups []repository.CompanyGroup
	call(creator, "GET", base+"/groups", nil, 200, &adminGroups)
	for _, g := range adminGroups {
		if g.PoolAvailableMicrocredits != nil {
			t.Fatal("company admin received group budget")
		}
	}
	call(creator, "POST", base+"/invite-code", gin.H{"days": 1}, 200, &issued)
	adminCode := gin.H{"code": issued.Code}
	call(owner, "POST", permissions, gin.H{"action": "demote"}, 200, nil)
	call(owner, "POST", "/team-codes/preview", leaderCode, 200, nil)
	call(owner, "POST", "/teams/"+managed.ID+"/members/"+delegated.MembershipID+"/permissions", gin.H{"action": "leader"}, 200, nil)
	call(owner, "POST", "/team-codes/preview", leaderCode, 404, nil)
	call(creator, "POST", base+"/leave", nil, 200, nil)
	call(creator, "POST", "/team-codes/join", adminCode, 404, nil)
	call(creator, "POST", "/team-codes/join", code, 404, nil)
	call(other, "GET", child+"/wallet", nil, 200, &newWallet)
	if newWallet.PoolAvailableMicrocredits != 300 || newWallet.MyAccount.AvailableMicrocredits != 450 {
		t.Fatal("离职后回收错误", newWallet)
	}
	call(other, "GET", child, nil, 200, &successor)
	if successor.Role != model.TeamLeader || successor.CreatedBy != creator {
		t.Fatal("handover changed creator or lost leader")
	}
	call(other, "GET", base, nil, 200, &employee)
	call(owner, "POST", base+"/members/"+employee.MembershipID+"/permissions", gin.H{"action": "owner"}, 200, nil)
	call(owner, "GET", base+"/groups", nil, 403, nil)
	call(other, "GET", base+"/groups", nil, 200, nil)
	move(owner, child+"/wallet/fund", "budget", 800, 403)
	verifyConcurrentTeamBudgets(t, repository.New(db), other, org.ID, group.ID, managed.ID)
}

func verifyConcurrentTeamBudgets(t *testing.T, repo *repository.Repository, owner, orgID, first, second string) {
	t.Helper()
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, id := range []string{first, second} {
		go func() {
			<-start
			_, err := repo.TransferTeamCredits(owner, id, "", "fund", 200, "competing-budgets")
			results <- err
		}()
	}
	close(start)
	a, b := <-results, <-results
	if !((a == nil && errors.Is(b, repository.ErrInsufficientCredits)) || (b == nil && errors.Is(a, repository.ErrInsufficientCredits))) {
		t.Fatalf("两个下属团队竞争同一笔组织预算，应仅一笔成功: %v, %v", a, b)
	}
	pool := func(id string) int64 {
		account, err := repo.CreditAccountByID(model.TeamPoolCreditAccountID(id))
		if err != nil {
			t.Fatal(err)
		}
		return account.AvailableMicrocredits
	}
	if pool(orgID) != 50 || pool(first)+pool(second) != 500 {
		t.Fatal("并发划拨后公共池总额不守恒")
	}
}

func verifyCompanyCreditScopes(t *testing.T, call func(string, string, string, any, int, any), db *gorm.DB, owner, member, outsider string) {
	t.Helper()
	overview := func(user string) repository.SpaceCreditOverview {
		t.Helper()
		var result repository.SpaceCreditOverview
		call(user, "GET", "/teams/credit-overview", nil, 200, &result)
		return result
	}
	if fresh := overview(member); fresh.Spaces == nil || len(fresh.Spaces) != 0 || fresh.Personal.AvailableMicrocredits != 0 {
		t.Fatalf("expected personal-only overview: %+v", fresh)
	}
	create := func(path, name string) repository.TeamSummary {
		t.Helper()
		var space repository.TeamSummary
		call(owner, "POST", path, gin.H{"name": name}, 200, &space)
		return space
	}
	company := create("/teams", "北岸公司")
	second := create("/teams", "南岸公司")
	if err := db.Model(&model.Team{}).Where("id = ?", company.ID).Update("type", model.SpaceOrganization).Error; err != nil {
		t.Fatal(err)
	}
	base := "/teams/" + company.ID
	group := create(base+"/groups", "剪辑组")
	groupBase := "/teams/" + group.ID
	pendingGroup := create(base+"/groups", "摄影组")
	if group.ParentID != company.ID || group.ParentName != company.Name {
		t.Fatalf("created group lost its company: %+v", group)
	}
	call(owner, "POST", groupBase+"/groups", gin.H{"name": "嵌套小组"}, 400, nil)
	invite := func(space repository.TeamSummary) repository.TeamInvitationView {
		t.Helper()
		var result repository.TeamInvitationView
		call(owner, "POST", "/teams/"+space.ID+"/invitations", gin.H{"inviteeUserId": member}, 200, &result)
		return result
	}
	join := func(space repository.TeamSummary) repository.TeamSummary {
		t.Helper()
		i := invite(space)
		if i.ParentName != space.ParentName {
			t.Fatalf("ambiguous invitation: %+v", i)
		}
		call(member, "POST", "/team-invitations/"+i.ID+"/accept", nil, 200, nil)
		var joined repository.TeamSummary
		call(member, "GET", "/teams/"+space.ID, nil, 200, &joined)
		return joined
	}
	call(owner, "POST", groupBase+"/invitations", gin.H{"inviteeUserId": member}, 409, nil)
	companyMember := join(company)
	join(second)
	call(member, "GET", groupBase+"/workspace/assets", nil, 403, nil)
	call(member, "POST", base+"/groups", gin.H{"name": "无权限"}, 403, nil)
	var candidates []repository.TeamInviteCandidate
	call(owner, "GET", groupBase+"/invite-candidates?q="+url.QueryEscape("相同昵称"), nil, 200, &candidates)
	if len(candidates) != 1 || candidates[0].ID != member {
		t.Fatalf("outside company: %+v", candidates)
	}
	groupMember := join(group)
	pending := invite(pendingGroup)
	move := func(path, key string, amount int64, status int) {
		t.Helper()
		call(owner, "POST", path, gin.H{"idempotencyKey": key, "amountMicrocredits": amount}, status, nil)
	}
	move(base+"/wallet/fund", "company-fund", 2_000_000, 200)
	move(groupBase+"/wallet/fund", "group-too-much", 2_000_001, 409)
	move(groupBase+"/wallet/fund", "group-fund", 1_500_000, 200)
	move(groupBase+"/wallet/fund", "group-fund", 1_500_000, 200)
	move(groupBase+"/wallet/withdraw", "group-return", 200_000, 200)
	move(groupBase+"/members/"+groupMember.MembershipID+"/allocate", "group-assign", 1_100_000, 200)
	move(base+"/members/"+companyMember.MembershipID+"/allocate", "company-assign", 600_000, 200)
	var got = overview(member)
	if got.Personal.AvailableMicrocredits != 0 || len(got.Spaces) != 3 {
		t.Fatalf("unexpected balances: %+v", got)
	}
	byID := map[string]repository.TeamSpaceCredit{}
	for _, row := range got.Spaces {
		byID[row.TeamID] = row
	}
	if a, b := byID[company.ID], byID[group.ID]; a.AvailableMicrocredits != 600_000 || a.PoolAvailableMicrocredits != 100_000 || b.AvailableMicrocredits != 1_100_000 || b.PoolAvailableMicrocredits != 200_000 || b.ParentName != company.Name || b.Role != model.TeamMember || byID[second.ID].Name != second.Name {
		t.Fatalf("pooled or incorrect member balances: %+v", got)
	}
	if overview(owner).Personal.AvailableMicrocredits != 0 {
		t.Fatal("group transfer charged owner's personal wallet")
	}
	for _, space := range overview(outsider).Spaces {
		if space.TeamID == company.ID || space.TeamID == group.ID {
			t.Fatal("foreign space leaked")
		}
	}
	var ledger struct{ Entries []model.CreditLedgerEntry }
	for _, scope := range []struct {
		team  string
		delta int64
	}{{company.ID, -1_500_000}, {group.ID, 1_500_000}} {
		call(owner, "GET", "/teams/"+scope.team+"/wallet/ledger", nil, 200, &ledger)
		matches := 0
		for _, entry := range ledger.Entries {
			if entry.Note == "group_fund" {
				matches++
				if entry.AvailableDeltaMicrocredits != scope.delta || entry.AccountID != model.TeamPoolCreditAccountID(scope.team) {
					t.Fatal(entry)
				}
			}
		}
		if matches != 1 {
			t.Fatalf("expected one in-scope ledger leg: %+v", ledger)
		}
	}
	call(member, "GET", groupBase+"/wallet/ledger", nil, 200, &ledger)
	if len(ledger.Entries) != 1 || ledger.Entries[0].MembershipID != groupMember.MembershipID {
		t.Fatalf("member ledger leaked: %+v", ledger)
	}
	call(owner, "PATCH", "/admin/settings/features", gin.H{"creditsEnabled": false}, 200, nil)
	call(member, "GET", groupBase+"/workspace/canvas-projects", nil, 200, nil)
	var noCredits []repository.CompanyGroup
	call(owner, "GET", base+"/groups", nil, 200, &noCredits)
	for _, g := range noCredits {
		if g.PoolAvailableMicrocredits != nil {
			t.Fatal("group budget returned with credits disabled")
		}
	}
	call(member, "GET", "/teams/credit-overview", nil, 403, nil)
	call(member, "GET", groupBase+"/wallet", nil, 403, nil)
	call(owner, "PATCH", "/admin/settings/features", gin.H{"creditsEnabled": true, "teamsEnabled": false}, 200, nil)
	for _, path := range []string{"/team-invitations", "/teams", "/teams/credit-overview", groupBase + "/wallet", groupBase + "/workspace/canvas-projects", groupBase + "/workspace/resources/r/file"} {
		call(member, "GET", path, nil, 403, nil)
	}
	call(member, "POST", "/team-invitations/"+pending.ID+"/accept", nil, 403, nil)
	call(member, "POST", groupBase+"/workspace/tasks/quote", gin.H{}, 403, nil)
	call(owner, "PATCH", "/admin/settings/features", gin.H{"teamsEnabled": true}, 200, nil)
	var wallet repository.TeamWalletView
	call(member, "GET", groupBase+"/wallet", nil, 200, &wallet)
	if wallet.MyAccount.AvailableMicrocredits != 1_100_000 || wallet.PoolAvailableMicrocredits != 200_000 || wallet.Pool != nil || wallet.Members != nil {
		t.Fatalf("feature toggle or privacy changed balances: %+v", wallet)
	}
	call(member, "POST", base+"/leave", nil, 200, nil)
	call(member, "POST", "/team-invitations/"+pending.ID+"/accept", nil, 409, nil)
	call(member, "GET", groupBase+"/workspace/canvas-projects", nil, 403, nil)
	if remaining := overview(member); len(remaining.Spaces) != 1 || remaining.Spaces[0].TeamID != second.ID {
		t.Fatalf("cascade crossed a company boundary: %+v", remaining)
	}
	for _, space := range overview(owner).Spaces {
		if (space.TeamID == group.ID && space.PoolAvailableMicrocredits != 1_300_000) || (space.TeamID == company.ID && space.PoolAvailableMicrocredits != 700_000) {
			t.Fatalf("reclaimed to wrong pool: %+v", space)
		}
	}
}
