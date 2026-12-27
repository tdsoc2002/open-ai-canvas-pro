package handler

import (
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/model"
	"yingce/backend/internal/service"
)

func teamEndpoint(svc *service.Service, run func(*gin.Context, string) (any, error)) gin.HandlerFunc {
	return func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		result, err := run(c, actor.ID)
		if err != nil {
			failService(c, err)
			return
		}
		if !c.Writer.Written() {
			ok(c, result)
		}
	}
}

func teamBody(c *gin.Context, value any, limit int64) error {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, limit)
	if err := c.ShouldBindJSON(value); err != nil {
		return service.BadAuthRequest("请求内容无效或超过大小限制")
	}
	return nil
}

func RegisterTeamWorkspaceRoutes(api *gin.RouterGroup, svc *service.Service) {
	guarded := api.Group("", RequireFeature(svc, service.FeatureTeams))
	registerTeamRoutes(guarded, svc)
	registerTeamAssetRoutes(guarded, svc)
	registerTeamWalletRoutes(guarded, svc)
	workspace := guarded.Group("/teams/:teamId/workspace", func(c *gin.Context) {
		// 旧标签页排队的写入不能借用重新加入后的成员身份。
		if expected := c.GetHeader("X-Canvas-Expected-Membership"); expected != "" {
			_, member, err := currentWorkspaceContent(c, svc)
			if err == nil && member.ID != expected {
				err = service.Forbidden("团队成员身份已变化，请重新打开工作区")
			}
			if err != nil {
				failService(c, err)
				c.Abort()
				return
			}
		}
	})
	registerToolReadRoutes(workspace, svc)
	registerSkillUsageRoutes(workspace.Group("", requireSkillAccess(svc)), svc)
	registerChannelModelQuoteRoute(workspace, svc)
	registerCanvasWorkspaceRoutes(workspace, svc)
	registerCanvasShareManagementRoutes(workspace, svc)
	registerCreationRunRoutes(workspace, svc)
	RegisterProjectRoutes(workspace.Group("", RequireFeature(svc, service.FeatureShortDrama)), svc)
	workspace.PATCH("/assets/status", teamEndpoint(svc, func(c *gin.Context, actor string) (any, error) {
		var req struct {
			IDs    []string                 `json:"ids"`
			Status model.AssetVersionStatus `json:"status"`
		}
		if err := teamBody(c, &req, 256<<10); err != nil {
			return nil, err
		}
		updatedAt, err := svc.ChangeTeamAssetStatus(actor, c.Param("teamId"), req.IDs, req.Status)
		return gin.H{"updatedAt": updatedAt}, err
	}))
	registerCreationHistoryRoutes(workspace, svc)
	registerWorkbenchTaskRoutes(workspace, svc)
}

func registerTeamRoutes(r *gin.RouterGroup, svc *service.Service) {
	teams := r.Group("/teams")
	teams.GET("", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) { return svc.ListMyTeams(userID) }))
	teams.POST("", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		if !enforceRateLimit(c, "team-create:"+userID, 10, time.Hour) {
			return nil, nil
		}
		var req struct {
			Name string `json:"name"`
		}
		if err := teamBody(c, &req, 4<<10); err != nil {
			return nil, err
		}
		return svc.CreateTeam(userID, req.Name)
	}))
	t := teams.Group("/:teamId")
	t.POST("/groups", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		if !enforceRateLimit(c, "team-create:"+userID, 10, time.Hour) {
			return nil, nil
		}
		var req struct {
			LeaderUserID string `json:"leaderUserId"`
			Name         string `json:"name"`
		}
		if err := teamBody(c, &req, 4<<10); err != nil {
			return nil, err
		}
		return svc.CreateTeamGroup(userID, c.Param("teamId"), req.Name, req.LeaderUserID)
	}))
	t.PATCH("", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		var req struct {
			Name string `json:"name"`
		}
		if err := teamBody(c, &req, 4<<10); err != nil {
			return nil, err
		}
		return gin.H{"updated": true}, svc.RenameTeam(userID, c.Param("teamId"), req.Name)
	}))
	t.GET("", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) { return svc.GetTeam(userID, c.Param("teamId")) }))
	t.GET("/invite-code", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		c.Header("Cache-Control", "no-store")
		page, pageSize, err := parsePaginationQuery(c, 3)
		if err != nil || pageSize > 100 {
			return nil, service.BadAuthRequest("页码须为正整数，每页数量须为 1 至 100")
		}
		return svc.ListTeamCodes(userID, c.Param("teamId"), page, pageSize)
	}))
	t.POST("/invite-code", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		var req struct {
			Days int `json:"days"`
		}
		if err := teamBody(c, &req, 1024); err != nil {
			return nil, err
		}
		c.Header("Cache-Control", "no-store")
		return svc.IssueTeamCode(userID, c.Param("teamId"), req.Days)
	}))
	t.DELETE("/invite-code/:linkId", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return gin.H{"revoked": true}, svc.RevokeTeamCode(userID, c.Param("teamId"), c.Param("linkId"))
	}))
	for path, join := range map[string]bool{"/team-codes/preview": false, "/team-codes/join": true} {
		r.POST(path, teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
			if !enforceRateLimit(c, "team-code:"+userID, 30, time.Minute) {
				return nil, nil
			}
			var req struct {
				Code string `json:"code"`
			}
			if err := teamBody(c, &req, 1024); err != nil {
				return nil, err
			}
			return svc.UseTeamCode(userID, req.Code, join)
		}))
	}
	t.GET("/groups", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return svc.ListSubteams(userID, c.Param("teamId"))
	}))
	t.POST("/members/:membershipId/permissions", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		var req struct {
			Action string `json:"action"`
		}
		if err := teamBody(c, &req, 1024); err != nil {
			return nil, err
		}
		return gin.H{"updated": true}, svc.ChangeTeamMember(userID, c.Param("teamId"), c.Param("membershipId"), req.Action)
	}))
	t.GET("/members", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) { return svc.TeamMembers(userID, c.Param("teamId")) }))
	t.GET("/invite-candidates", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		if !enforceRateLimit(c, "team-search:"+userID, 60, time.Minute) {
			return nil, nil
		}
		return svc.SearchTeamCandidates(userID, c.Param("teamId"), c.Query("q"))
	}))
	t.GET("/invitations", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return svc.TeamInvitations(userID, c.Param("teamId"))
	}))
	t.POST("/invitations", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		if !enforceRateLimit(c, "team-invite:"+userID, 60, time.Hour) {
			return nil, nil
		}
		var req struct {
			InviteeUserID string `json:"inviteeUserId"`
		}
		if err := teamBody(c, &req, 4<<10); err != nil {
			return nil, err
		}
		return svc.InviteTeamUser(userID, c.Param("teamId"), req.InviteeUserID)
	}))
	t.POST("/invitations/:id/revoke", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return svc.ResolveTeamInvitation(userID, c.Param("teamId"), c.Param("id"), model.InvitationRevoked)
	}))
	t.DELETE("/members/:membershipId", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return gin.H{"removed": true}, svc.EndTeamMembership(userID, c.Param("teamId"), c.Param("membershipId"), false)
	}))
	t.POST("/leave", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return gin.H{"left": true}, svc.EndTeamMembership(userID, c.Param("teamId"), "", true)
	}))
	r.GET("/team-invitations", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) { return svc.MyTeamInvitations(userID) }))
	for action, decision := range map[string]string{"accept": model.InvitationAccepted, "reject": model.InvitationRejected} {
		r.POST("/team-invitations/:id/"+action, teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
			return svc.ResolveTeamInvitation(userID, "", c.Param("id"), decision)
		}))
	}
}
