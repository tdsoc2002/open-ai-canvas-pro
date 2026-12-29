// 管理端上游调用日志接口：分页、详情、媒体预览、查询上游任务与 CSV 导出。

package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func registerAdminAPILogRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/admin/media-deliveries", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, limit, err := parsePaginationQuery(c, 20)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if values, present := c.GetQueryArray("limit"); present {
			size, err := strconv.Atoi(values[0])
			if err != nil || size < 1 || size > 100 {
				fail(c, http.StatusBadRequest, errors.New("limit 必须是 1–100 之间的整数"))
				return
			}
			limit = size
		}
		result, err := svc.AdminMediaDeliveries(user, page, limit)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/admin/media-deliveries/:id/retry", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			Phase string `json:"phase"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if err := svc.AdminRetryMediaDelivery(user, c.Param("id"), req.Phase); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"queued": true})
	})
	r.GET("/admin/api-logs", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, limit, err := parsePaginationQuery(c, 50)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		logs, err := svc.AdminAPICallLogs(user, service.APICallLogQuery{AnalyticsQuery: analyticsQuery(c), RecordType: c.Query("recordType"), Keyword: c.Query("keyword"), Status: c.Query("status"), Page: page, Limit: limit})
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, logs)
	})
	r.GET("/admin/api-logs/:id/media", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		delivery, err := svc.PrepareAdminAPICallLogMediaDelivery(user, c.Param("id"), resourceAccessOptions(c), c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		var disposition string
		if c.Query("download") == "1" {
			disposition = "attachment"
		}
		serveResourceDelivery(c, delivery, "private, no-cache", disposition)
	})
	r.GET("/admin/api-logs/:id/references/:refId/media", func(c *gin.Context) {
		c.Header("Cache-Control", "private, no-store")
		c.Header("Referrer-Policy", "no-referrer")
		c.Header("X-Content-Type-Options", "nosniff")
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.RequireAdmin(user); err != nil {
			failService(c, err)
			return
		}
		// The route accepts no delivery overrides or arbitrary URL parameters.
		if len(c.Request.URL.Query()) != 0 {
			failService(c, service.BadAuthRequest("原始媒体接口不接受查询参数"))
			return
		}
		delivery, err := svc.PrepareAdminAPICallLogReferenceDelivery(user, c.Param("id"), c.Param("refId"), c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		serveResourceDelivery(c, delivery, "private, no-store", "")
	})
	r.GET("/admin/api-logs/:id", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		log, err := svc.AdminAPICallLog(user, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"log": log})
	})
	r.POST("/admin/api-logs/:id/query-task", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			ProviderRequestID string `json:"providerRequestId"`
		}
		if c.Request.ContentLength != 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				fail(c, http.StatusBadRequest, err)
				return
			}
		}
		result, err := svc.AdminQueryFailedVideoTask(c.Request.Context(), user, c.Param("id"), req.ProviderRequestID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.POST("/admin/api-logs/:id/recover-url", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			URL               string `json:"url"`
			ProviderRequestID string `json:"providerRequestId"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if err := svc.RequireAdmin(user); err != nil {
			failService(c, err)
			return
		}
		id := c.Param("id")
		respondMediaTransfer(c, svc, "admin:"+user.ID, "recovery:"+id+"\x00"+req.URL+"\x00"+req.ProviderRequestID, func(ctx context.Context) (any, error) {
			return svc.AdminRecoverVideoByURL(ctx, user, id, req.URL, req.ProviderRequestID)
		})
	})
	r.GET("/admin/media-transfers/:transfer", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err == nil {
			err = svc.RequireAdmin(user)
		}
		if err != nil {
			failService(c, err)
			return
		}
		readMediaTransfer(c, svc, "admin:"+user.ID)
	})
	r.POST("/admin/api-logs/:id/recover-media", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			// charge：订单已退款时恢复后补扣；waive：免除扣费。订单未退款时忽略。
			RefundedBilling string `json:"refundedBilling"`
		}
		if c.Request.ContentLength != 0 {
			if err := c.ShouldBindJSON(&req); err != nil {
				fail(c, http.StatusBadRequest, err)
				return
			}
		}
		task, err := svc.AdminRecoverTaskMedia(user, c.Param("id"), req.RefundedBilling)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"task": task})
	})
	r.POST("/admin/api-logs/recover-batch", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req struct {
			IDs []string `json:"ids"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.AdminBatchQueryFailedVideoTasks(c.Request.Context(), user, req.IDs)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, result)
	})
	r.GET("/admin/api-logs-export.csv", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		selectedIDs := []string(nil)
		if value := strings.TrimSpace(c.Query("ids")); value != "" {
			selectedIDs = strings.Split(value, ",")
		}
		data, err := svc.AdminAPICallLogsCSV(user, service.APICallLogQuery{AnalyticsQuery: analyticsQuery(c), RecordType: c.Query("recordType"), Keyword: c.Query("keyword"), Status: c.Query("status"), IDs: selectedIDs})
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Content-Disposition", "attachment; filename=api-calls-"+time.Now().UTC().Format("20060102-150405")+".csv")
		c.Data(http.StatusOK, "text/csv; charset=utf-8", data)
	})
}
