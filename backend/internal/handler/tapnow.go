package handler

import (
	"net/http"
	"strings"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func RegisterTapNowRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/canvas-projects/:id/import/tapnow", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
		var req service.TapNowImportRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.ImportTapNow(ownerKey, c.Param("id"), strings.TrimSpace(req.ShareID))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
}
