package handler

import (
	"errors"
	"net/http"
	"time"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func RegisterCanvasShareRoutes(r *gin.RouterGroup, svc *service.Service) {
	registerCanvasShareManagementRoutes(r, svc)
	registerPublicCanvasShareRoutes(r, svc)
}

func registerCanvasShareManagementRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/canvas-projects/:id/share", func(c *gin.Context) {
		owner, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		share, err := svc.CanvasShareStatus(owner, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, gin.H{"share": share})
	})

	r.POST("/canvas-projects/:id/share", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 8<<10)
		var req service.CanvasShareRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		owner, err := svc.CanvasShareManagerKey(user.ID, c.Param("teamId"))
		if err != nil {
			failService(c, err)
			return
		}
		share, err := svc.CreateCanvasShare(owner, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"share": share})
	})

	r.DELETE("/canvas-projects/:id/share", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		owner, err := svc.CanvasShareManagerKey(user.ID, c.Param("teamId"))
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteCanvasShare(owner, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"id": c.Param("id")})
	})
}

func registerPublicCanvasShareRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/public/canvas-shares/:token", func(c *gin.Context) {
		if !enforceRateLimit(c, "public-canvas:"+c.ClientIP(), 120, time.Minute) {
			return
		}
		viewerID := ""
		if user, err := currentUser(c, svc); err == nil && user != nil {
			viewerID = user.ID
		}
		share, err := svc.PublicCanvasShareForViewer(c.Param("token"), viewerID)
		if err != nil {
			fail(c, http.StatusNotFound, errors.New("分享链接无效或已失效"))
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("X-Robots-Tag", "noindex, nofollow")
		ok(c, share)
	})

	r.GET("/public/canvas-shares/:token/resources/:resourceId/file", func(c *gin.Context) {
		if !enforceRateLimit(c, "public-canvas-resource:"+c.ClientIP(), 300, time.Minute) {
			return
		}
		viewerID := ""
		if user, err := currentUser(c, svc); err == nil && user != nil {
			viewerID = user.ID
		}
		opts := resourceAccessOptions(c)
		delivery, err := svc.PrepareSharedCanvasResourceDeliveryForViewer(c.Param("token"), c.Param("resourceId"), viewerID, opts, c.GetHeader("Range"))
		if err != nil {
			fail(c, http.StatusNotFound, errors.New("分享资源不存在"))
			return
		}
		c.Header("Content-Security-Policy", "sandbox")
		c.Header("X-Robots-Tag", "noindex, nofollow")
		serveResourceDelivery(c, delivery, "no-store", "")
	})
}
