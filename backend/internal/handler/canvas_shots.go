package handler

import (
	"github.com/gin-gonic/gin"
	"yingce/backend/internal/service"
)

func registerCanvasShotRoutes(r *gin.RouterGroup, svc *service.Service) {
	const path = "/canvas-projects/:id/shots"
	r.GET(path, teamEndpoint(svc, func(c *gin.Context, user string) (any, error) {
		page, _, err := parsePaginationQuery(c, 20)
		if err != nil || page > 1000000 {
			return nil, service.BadAuthRequest("页码无效")
		}
		return svc.CanvasShotReport(c.Request.Context(), user, c.Param("teamId"), c.Param("id"), c.Query("creationId"), page)
	}))
	r.POST(path, teamEndpoint(svc, func(c *gin.Context, user string) (any, error) {
		var change service.CanvasShotChange
		if err := teamBody(c, &change, 1<<20); err != nil {
			return nil, err
		}
		return svc.ChangeCanvasShots(c.Request.Context(), user, c.Param("teamId"), c.Param("id"), change)
	}))
}
