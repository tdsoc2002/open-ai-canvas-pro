package handler

import (
	"time"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

func registerTeamWalletRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/teams/credit-overview", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return svc.MySpaceCreditOverview(userID)
	}))
	t := r.Group("/teams/:teamId")
	read := t.Group("", RequireFeature(svc, service.FeatureCredits))
	read.GET("/consumption", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		var query service.TeamCostQuery
		if err := c.ShouldBindQuery(&query); err != nil {
			return nil, service.BadAuthRequest("消费筛选条件无效")
		}
		page, limit, err := parsePaginationQuery(c, 20)
		if err != nil {
			return nil, err
		}
		return svc.TeamConsumption(c.Request.Context(), userID, c.Param("teamId"), query, page, limit)
	}))
	for ext, contentType := range map[string]string{"csv": "text/csv; charset=utf-8", "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"} {
		read.GET("/consumption/export."+ext, teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
			var query service.TeamCostQuery
			if err := c.ShouldBindQuery(&query); err != nil {
				return nil, service.BadAuthRequest("消费筛选条件无效")
			}
			export := svc.TeamConsumptionCSV
			if ext == "xlsx" {
				export = svc.TeamConsumptionWorkbook
			}
			data, err := export(c.Request.Context(), userID, c.Param("teamId"), query)
			if err != nil {
				return nil, err
			}
			c.Header("Content-Disposition", "attachment; filename=team-costs."+ext)
			c.Header("Cache-Control", "private, no-store")
			c.Data(200, contentType, data)
			return nil, nil
		}))
	}
	read.GET("/budget", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		return svc.OrganizationTeamBudget(userID, c.Param("teamId"))
	}))
	read.GET("/wallet", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) { return svc.GetTeamWallet(userID, c.Param("teamId")) }))
	read.GET("/wallet/ledger", teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
		page, limit, err := parsePaginationQuery(c, 30)
		if err != nil {
			return nil, err
		}
		return svc.GetTeamWalletLedger(userID, c.Param("teamId"), page, limit)
	}))
	for path, operation := range map[string]string{"/wallet/fund": "fund", "/wallet/withdraw": "withdraw", "/members/:membershipId/allocate": "allocate", "/members/:membershipId/reclaim": "reclaim"} {
		t.POST(path, teamEndpoint(svc, func(c *gin.Context, userID string) (any, error) {
			if !enforceRateLimit(c, "team-wallet:"+userID, 60, time.Minute) {
				return nil, nil
			}
			var req struct {
				AmountMicrocredits int64  `json:"amountMicrocredits"`
				IdempotencyKey     string `json:"idempotencyKey"`
			}
			if err := teamBody(c, &req, 4<<10); err != nil {
				return nil, err
			}
			return svc.TransferTeamCredits(userID, c.Param("teamId"), c.Param("membershipId"), operation, req.AmountMicrocredits, req.IdempotencyKey)
		}))
	}
}
