package handler

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"yingce/backend/internal/model"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

const statusClientClosedRequest = 499

func RegisterUserDataRoutes(r *gin.RouterGroup, svc *service.Service) {
	registerWorkspaceDataRoutes(r, svc)
	registerAccountDataRoutes(r, svc)
}

func registerWorkspaceDataRoutes(r *gin.RouterGroup, svc *service.Service) {
	registerWorkspaceAssetBatchRoutes(r, svc)
	registerWorkspaceContentRoutes(r, svc)
	registerWorkspaceResourceRoutes(r, svc)
}

func currentContentKey(c *gin.Context, svc *service.Service) (string, error) {
	owner, _, err := currentWorkspaceContent(c, svc)
	return owner, err
}

func currentWorkspaceContent(c *gin.Context, svc *service.Service) (string, *model.TeamMembership, error) {
	actor, err := currentUser(c, svc)
	if err != nil {
		return "", nil, err
	}
	return svc.WorkspaceContent(actor.ID, c.Param("teamId"))
}

func registerWorkspaceAssetBatchRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/resources/access", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req []service.ResourceAccessRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		result, err := svc.ResourceAccessBatch(ownerKey, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"items": result})
	})
	r.POST("/assets/batch-delete", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 256<<10)
		var ids []string
		if err := c.ShouldBindJSON(&ids); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if err := svc.DeleteWorkspaceAssets(actor.ID, c.Param("teamId"), ids); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"ids": ids})
	})
	r.POST("/assets/batch", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
		var req struct {
			IDs []string `json:"ids"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		assets, err := svc.UserAssetsByIDs(ownerKey, req.IDs)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"assets": assets})
	})
}

func registerAccountDataRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/settings/prompt-templates", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		preferences, err := svc.UserPromptPreferences(user)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"preferences": preferences})
	})
	r.PATCH("/settings/prompt-templates/:operation", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req service.UserPromptCustomizationRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		customization, err := svc.UpdateUserPromptCustomization(user, c.Param("operation"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"customization": customization})
	})
	r.DELETE("/settings/prompt-templates/:operation", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.ResetUserPromptCustomization(user, c.Param("operation")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"ok": true})
	})
	registerAccountResourceExtras(r, svc)
}

func registerWorkspaceResourceRoutes(r *gin.RouterGroup, svc *service.Service) {
	r.GET("/resources", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		pageSize, err := parsePositiveQueryInt(c.Query("pageSize"), 200)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		resources, err := svc.Resources(ownerKey, pageSize)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"resources": resources})
	})
	r.GET("/resources/storage-usage", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		usage, err := svc.AccountFileStorageUsage(ownerKey)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"usage": usage})
	})
	registerWorkspaceResourceFiles(r, svc)
	registerWorkspaceVideoPosters(r, svc)
}

func registerWorkspaceVideoPosters(r *gin.RouterGroup, svc *service.Service) {
	videoOwner := func(c *gin.Context, rateKey string) (string, bool) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return "", false
		}
		policy, available := loadRuntimePolicy(c, svc)
		return ownerKey, available && enforceRateLimit(c, rateKey+ownerKey, policy.Request.ResourceUploadPerMinute, time.Minute)
	}
	r.POST("/resources/:id/video-poster", func(c *gin.Context) {
		ownerKey, allowed := videoOwner(c, "resource-video-poster:")
		if !allowed {
			return
		}
		id := c.Param("id")
		respondMediaTransfer(c, svc, ownerKey, "preview:poster:"+id, func(ctx context.Context) (any, error) {
			poster, err := svc.EnsureResourceVideoPoster(ctx, ownerKey, id)
			if err != nil {
				return nil, err
			}
			return gin.H{"resource": gin.H{"id": poster.ID, "width": poster.Width, "height": poster.Height, "size": poster.Size, "mimeType": poster.MimeType}}, nil
		})
	})
	r.GET("/resources/:id/video-poster/hd", func(c *gin.Context) {
		ownerKey, allowed := videoOwner(c, "resource-video-poster-hd:")
		if !allowed {
			return
		}
		ctx := c.Request.Context()
		data, err := svc.ResourceHDVideoPoster(ctx, ownerKey, c.Param("id"))
		if ctx.Err() == context.Canceled {
			c.Status(statusClientClosedRequest)
			return
		}
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "private, no-store")
		c.Data(http.StatusOK, "image/jpeg", data)
	})
	r.POST("/resources/:id/video-playback", func(c *gin.Context) {
		ownerKey, allowed := videoOwner(c, "resource-video-playback:")
		if !allowed {
			return
		}
		id := c.Param("id")
		respondMediaTransfer(c, svc, ownerKey, "preview:playback:"+id, func(ctx context.Context) (any, error) {
			access, err := svc.EnsureResourceVideoPlayback(ctx, ownerKey, id)
			if err != nil {
				return nil, err
			}
			return gin.H{"access": access}, nil
		})
	})
}

func registerAccountResourceExtras(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/resources/:id/ark-private-asset", func(c *gin.Context) {
		user, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "resources-ark-private-asset:"+user.ID, policy.Request.ResourceImportPerMinute, time.Minute) {
			return
		}
		result, err := svc.SyncResourceToArkPrivateAsset(c.Request.Context(), user, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"sync": result})
	})
	publicResourceHandler := func(c *gin.Context) {
		delivery, err := svc.PreparePublicResourceDelivery(c.Param("id"), c.Query("expires"), c.Query("signature"), resourceAccessOptions(c), c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		serveResourceDelivery(c, delivery, publicResourceCacheControl(c, delivery, time.Now().UTC()), "")
	}
	r.GET("/public/resources/:id/file", publicResourceHandler)
	r.HEAD("/public/resources/:id/file", publicResourceHandler)
	r.GET("/public/resources/:id/file/:filename", publicResourceHandler)
	r.HEAD("/public/resources/:id/file/:filename", publicResourceHandler)
}

func registerWorkspaceResourceFiles(r *gin.RouterGroup, svc *service.Service) {
	r.POST("/resources", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "resources-upload:"+ownerKey, policy.Request.ResourceUploadPerMinute, time.Minute) {
			return
		}
		file, err := c.FormFile("file")
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		width, _ := strconv.Atoi(c.PostForm("width"))
		height, _ := strconv.Atoi(c.PostForm("height"))
		durationMs, _ := strconv.ParseInt(c.PostForm("durationMs"), 10, 64)
		resource, err := svc.UploadResource(ownerKey, file, c.PostForm("kind"), width, height, durationMs, c.GetHeader("X-Idempotency-Key"))
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"resource": resource})
	})
	r.POST("/resources/import", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "resources-import:"+ownerKey, policy.Request.ResourceImportPerMinute, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req struct {
			URL        string `json:"url"`
			Kind       string `json:"kind"`
			Width      int    `json:"width"`
			Height     int    `json:"height"`
			DurationMs int64  `json:"durationMs"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		key := c.GetHeader("X-Idempotency-Key")
		identity := key
		if identity == "" {
			identity = newUploadSessionID()
		}
		respondMediaTransfer(c, svc, ownerKey, "import:"+identity+"\x00"+req.URL, func(ctx context.Context) (any, error) {
			resource, err := svc.ImportResourceURL(ctx, ownerKey, req.URL, req.Kind, req.Width, req.Height, req.DurationMs, key)
			if err != nil {
				return nil, err
			}
			return gin.H{"resource": resource}, nil
		})
	})
	r.GET("/resources/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		resource, err := svc.Resource(ownerKey, c.Param("id"))
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return
		}
		ok(c, gin.H{"resource": resource})
	})
	fileHandler := func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if c.Query("fallback") == "1" && c.Query("download") == "1" && c.Query("access") != "1" {
			delivery, err := svc.PrepareOriginalDownload(ownerKey, c.Param("id"), c.GetHeader("Range"))
			if err != nil {
				failService(c, err)
				return
			}
			serveResourceDelivery(c, delivery, "private, no-store", originalDownloadDisposition(delivery.Resource))
			return
		}
		options := resourceAccessOptions(c)
		// 图片格式转码：客户端在下载时带 format=jpeg，原件为 PNG/WebP 时由平台读取
		// 原字节转码输出，兜底那些忽略 output_format 参数的模型/渠道。转码不可行或
		// 失败时回落到原交付链路（重定向或原格式流）。
		if targetFormat := strings.ToLower(strings.TrimSpace(c.Query("format"))); targetFormat == "jpeg" {
			if resource, resErr := svc.Resource(ownerKey, c.Param("id")); resErr == nil &&
				imageTranscodeEligible(resource.MimeType, resource.Size, targetFormat) {
				if stream, streamErr := svc.OpenResourceRange(ownerKey, resource.ID, ""); streamErr == nil {
					if tryServeImageTranscoded(c, stream.Body, resource.MimeType, resource.Size, targetFormat) {
						stream.Body.Close()
						return
					}
					stream.Body.Close()
				}
			}
		}
		delivery, err := svc.PrepareResourceDelivery(ownerKey, c.Param("id"), options, c.GetHeader("Range"))
		if err != nil {
			failService(c, err)
			return
		}
		cache := "private, no-cache"
		if c.Param("teamId") != "" {
			cache = "private, no-store"
		}
		serveResourceDelivery(c, delivery, cache, "")
	}
	r.GET("/resources/:id/file", fileHandler)
	r.HEAD("/resources/:id/file", fileHandler)
}

func registerWorkspaceContentRoutes(r *gin.RouterGroup, svc *service.Service) {
	registerCanvasFolderRoutes(r, svc)
	registerCanvasShotRoutes(r, svc)
	r.GET("/assets", func(c *gin.Context) {
		ownerKey, member, err := currentWorkspaceContent(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		page, pageSize, err := parsePaginationQuery(c, 40)
		if err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		var folderID *string
		if value, present := c.GetQuery("folderId"); present {
			folderID = &value
		}
		assets, err := svc.UserAssetsPage(ownerKey, page, pageSize, service.UserAssetPageFilter{
			Member: member,
			Kind:   c.Query("kind"), Category: c.Query("category"), FolderID: folderID,
			Uncategorized: c.Query("uncategorized") == "1", Status: c.Query("status"), Query: c.Query("q"),
		})
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, assets)
	})
	r.GET("/asset-folders", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		folders, err := svc.AssetFolders(ownerKey)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"folders": folders})
	})
	r.POST("/asset-folders", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.CreateAssetFolderRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		folder, err := svc.CreateAssetFolder(ownerKey, req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"folder": folder})
	})
	r.PATCH("/asset-folders/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.UpdateAssetFolderRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		folder, err := svc.UpdateAssetFolder(ownerKey, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"folder": folder})
	})
	r.DELETE("/asset-folders/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteAssetFolder(ownerKey, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"id": c.Param("id")})
	})
	r.PATCH("/assets/folder", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		var req service.MoveUserAssetsRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		if err := svc.MoveUserAssetsToFolder(ownerKey, req); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"assetIds": req.AssetIDs, "folderId": req.FolderID})
	})
	r.GET("/user-data/snapshot", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		snapshot, err := svc.UserDataSnapshot(ownerKey)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, snapshot)
	})
	r.GET("/assets/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		asset, err := svc.UserAsset(ownerKey, c.Param("id"))
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return
		}
		ok(c, gin.H{"asset": asset})
	})
	r.PUT("/assets/:id", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "assets-write:"+actor.ID, policy.Request.AssetWritePerMinute, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 5<<20)
		var req struct {
			Asset json.RawMessage `json:"asset"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				fail(c, http.StatusRequestEntityTooLarge, errors.New("素材请求过大，请缩短文本后重试"))
				return
			}
			fail(c, http.StatusBadRequest, err)
			return
		}
		var identity struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(req.Asset, &identity) != nil || identity.ID != c.Param("id") {
			fail(c, http.StatusBadRequest, service.BadAuthRequest("素材 ID 与请求路径不一致"))
			return
		}
		asset, err := svc.UpsertWorkspaceAsset(actor.ID, c.Param("teamId"), req.Asset)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"asset": asset})
	})
	r.PATCH("/assets/:id/library", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "assets-write:"+actor.ID, policy.Request.AssetWritePerMinute, time.Minute) {
			return
		}
		body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10))
		var req map[string]json.RawMessage
		if err != nil || json.Unmarshal(body, &req) != nil || req == nil {
			failService(c, service.BadAuthRequest("保存素材请求必须是 JSON 对象"))
			return
		}
		var resourceID string
		if len(req) != 0 && (len(req) != 1 || json.Unmarshal(req["resourceId"], &resourceID) != nil || resourceID == "" || strings.TrimSpace(resourceID) != resourceID || len(resourceID) > 36) {
			failService(c, service.BadAuthRequest("保存素材请求仅允许有效的 resourceId"))
			return
		}
		asset, err := svc.SaveWorkspaceAssetToLibrary(actor.ID, c.Param("teamId"), c.Param("id"), resourceID)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"asset": asset})
	})
	r.DELETE("/assets/:id", func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteWorkspaceAssets(actor.ID, c.Param("teamId"), []string{c.Param("id")}); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"id": c.Param("id")})
	})
	r.GET("/canvas-projects", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if c.Query("page") != "" {
			page, pageSize, pageErr := parsePaginationQuery(c, 40)
			if pageErr != nil {
				fail(c, http.StatusBadRequest, pageErr)
				return
			}
			result, pageErr := svc.UserCanvasProjectsPage(ownerKey, page, pageSize, c.Query("projectId"), c.Query("q"), c.Query("sort"), c.Query("folderId"))
			if pageErr != nil {
				failService(c, pageErr)
				return
			}
			ok(c, result)
			return
		}
		projects, err := svc.UserCanvasProjectSummaries(ownerKey)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"projects": projects})
	})
	r.GET("/canvas-projects/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		metadata, err := svc.UserCanvasProjectMetadata(ownerKey, c.Param("id"))
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return
		}
		etag := canvasProjectResponseETag(metadata)
		c.Header("ETag", etag)
		c.Header("Cache-Control", "private, no-cache")
		addVaryHeader(c, "Accept-Encoding")
		if ifNoneMatch(c.GetHeader("If-None-Match"), etag) {
			c.Status(http.StatusNotModified)
			return
		}
		project, err := svc.UserCanvasProject(ownerKey, c.Param("id"))
		if err != nil {
			fail(c, http.StatusNotFound, err)
			return
		}
		okCanvasProject(c, project)
	})
	r.POST("/canvas-projects/:id/upload-recovery", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
		var req struct {
			Targets []service.CanvasUploadRecoveryTarget `json:"targets"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, err)
			return
		}
		items, err := svc.RecoverCanvasUploads(ownerKey, c.Param("id"), req.Targets)
		if err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"items": items})
	})
	r.GET("/canvas-projects/:id/sync-status", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		status, err := svc.UserCanvasSyncStatus(ownerKey, c.Param("id"))
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, status)
	})
	r.POST("/canvas-projects/:id/edit-lease", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if !enforceRateLimit(c, "canvas-lease:"+ownerKey, 240, time.Minute) {
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
		var req service.CanvasEditLeaseRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			fail(c, http.StatusBadRequest, service.BadAuthRequest("编辑租约请求格式错误"))
			return
		}
		result, err := svc.ChangeUserCanvasEditLease(ownerKey, c.Param("id"), req)
		if err != nil {
			failService(c, err)
			return
		}
		c.Header("Cache-Control", "no-store")
		ok(c, result)
	})
	r.PATCH("/canvas-projects/:id/operations", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		policy, available := loadRuntimePolicy(c, svc)
		if !available || !enforceRateLimit(c, "canvas-write:"+ownerKey, policy.Request.CanvasWritePerMinute, time.Minute) {
			return
		}
		// 字段级并发校验同时提交 before 和 patch，允许各一份 4 MiB 文档及操作信封。
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 9<<20)
		var req service.CanvasOperationsRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			logCanvasOperationsFailure(c, "decode_request", nil, err)
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				fail(c, http.StatusRequestEntityTooLarge, errors.New("画布操作请求超过 9 MiB，请缩短文本或分次保存"))
				return
			}
			fail(c, http.StatusBadRequest, service.BadAuthRequest("画布操作请求格式错误"))
			return
		}
		project, err := svc.ApplyUserCanvasOperations(ownerKey, c.Param("id"), req)
		if err != nil {
			logCanvasOperationsFailure(c, "apply_operations", &req, err)
			failService(c, err)
			return
		}
		ok(c, gin.H{"project": project, "mutationId": req.MutationID})
	})
	r.DELETE("/canvas-projects/:id", func(c *gin.Context) {
		ownerKey, err := currentContentKey(c, svc)
		if err != nil {
			failService(c, err)
			return
		}
		if err := svc.DeleteUserCanvasProject(ownerKey, c.Param("id")); err != nil {
			failService(c, err)
			return
		}
		ok(c, gin.H{"id": c.Param("id")})
	})
}

func okCanvasProject(c *gin.Context, project json.RawMessage) {
	payload, err := json.Marshal(gin.H{
		"code": service.CodeOK,
		"data": gin.H{"project": project},
		"msg":  "ok",
	})
	if err != nil {
		failInternal(c, http.StatusInternalServerError, err)
		return
	}
	if len(payload) >= 1024 && acceptsGzip(c.GetHeader("Accept-Encoding")) {
		var compressed bytes.Buffer
		writer, err := gzip.NewWriterLevel(&compressed, gzip.BestSpeed)
		if err != nil {
			failInternal(c, http.StatusInternalServerError, err)
			return
		}
		_, writeErr := writer.Write(payload)
		closeErr := writer.Close()
		if writeErr != nil || closeErr != nil {
			failInternal(c, http.StatusInternalServerError, errors.Join(writeErr, closeErr))
			return
		}
		c.Header("Content-Encoding", "gzip")
		c.Header("Content-Length", strconv.Itoa(compressed.Len()))
		c.Data(http.StatusOK, "application/json; charset=utf-8", compressed.Bytes())
		return
	}
	c.Data(http.StatusOK, "application/json; charset=utf-8", payload)
}

func acceptsGzip(header string) bool {
	wildcardAccepted := false
	for _, item := range strings.Split(header, ",") {
		parts := strings.Split(item, ";")
		encoding := strings.TrimSpace(strings.ToLower(parts[0]))
		accepted := true
		for _, parameter := range parts[1:] {
			name, value, found := strings.Cut(strings.TrimSpace(parameter), "=")
			if found && strings.EqualFold(strings.TrimSpace(name), "q") {
				quality, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				accepted = err == nil && quality > 0
			}
		}
		if encoding == "gzip" {
			return accepted
		}
		if encoding == "*" {
			wildcardAccepted = accepted
		}
	}
	return wildcardAccepted
}

func addVaryHeader(c *gin.Context, value string) {
	for _, existing := range c.Writer.Header().Values("Vary") {
		for _, token := range strings.Split(existing, ",") {
			if strings.EqualFold(strings.TrimSpace(token), value) {
				return
			}
		}
	}
	c.Header("Vary", strings.Join(append(c.Writer.Header().Values("Vary"), value), ", "))
}

func canvasProjectResponseETag(project *model.CanvasProject) string {
	return `W/` + strconv.Quote(fmt.Sprintf("canvas-%d", project.Revision))
}

func resourceResponseETag(resource *model.Resource) string {
	value := strings.Trim(strings.TrimSpace(resource.ETag), `"`)
	if value == "" {
		value = fmt.Sprintf("%s-%d-%d", resource.ID, resource.Size, resource.UpdatedAt.UnixNano())
	}
	return strconv.Quote(value)
}

func ifNoneMatch(header string, etag string) bool {
	normalize := func(value string) string {
		value = strings.TrimSpace(value)
		if len(value) >= 2 && strings.EqualFold(value[:2], "W/") {
			return strings.TrimSpace(value[2:])
		}
		return value
	}
	etag = normalize(etag)
	for _, candidate := range strings.Split(header, ",") {
		candidate = normalize(candidate)
		if candidate == "*" || candidate == etag {
			return true
		}
	}
	return false
}
