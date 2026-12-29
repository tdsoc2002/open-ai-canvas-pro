package handler

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"

	"yingce/backend/internal/service"
)

func respondMediaTransfer(c *gin.Context, svc *service.Service, owner, key string, run func(context.Context) (any, error)) {
	if c.Query("async") != "1" {
		result, err := run(c.Request.Context())
		if err != nil && c.Request.Context().Err() == context.Canceled {
			c.Status(statusClientClosedRequest)
			return
		}
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
		return
	}
	id, err := svc.StartMediaTransfer(owner, key, run)
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, gin.H{"transferId": id})
}

func readMediaTransfer(c *gin.Context, svc *service.Service, owner string) {
	c.Header("Cache-Control", "no-store")
	result, _, err := svc.MediaTransferResult(owner, c.Param("transfer"), c.Request.Method == http.MethodDelete)
	if err != nil {
		failService(c, err)
		return
	}
	ok(c, result)
}
