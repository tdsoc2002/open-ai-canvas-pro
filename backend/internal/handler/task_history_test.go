package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"yingce/backend/internal/auth"
	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func TestTaskHistoryHTTP(t *testing.T) {
	t.Setenv("REDIS_URL", "")
	for _, driver := range []string{"sqlite", "postgres"} {
		t.Run(driver, func(t *testing.T) {
			dsn := ":memory:"
			if driver == "postgres" {
				dsn = os.Getenv("CANVAS_TEST_POSTGRES_DSN")
				if dsn == "" {
					t.Skip("CANVAS_TEST_POSTGRES_DSN is not configured")
				}
			}
			db, err := database.Open(database.Config{Driver: driver, DSN: dsn})
			if err != nil {
				t.Fatal(err)
			}
			sqlDB, err := db.DB()
			if err != nil {
				t.Fatal(err)
			}
			defer sqlDB.Close()
			tx := db.Begin()
			defer tx.Rollback()
			if driver == "postgres" {
				schema := fmt.Sprintf("task_history_%d", time.Now().UnixNano())
				for _, stmt := range []string{"CREATE SCHEMA " + schema, "SET LOCAL search_path TO " + schema} {
					if err := tx.Exec(stmt).Error; err != nil {
						t.Fatal(err)
					}
				}
			}
			if err := tx.AutoMigrate(&model.User{}, &model.AuthSession{}, &model.Task{}, &model.TaskResourceReference{}, &model.ApiCallLog{}, &model.BillingOrder{}, &model.Resource{}, &model.Asset{}, &model.AssetVersion{}, &model.AssetRepresentation{}); err != nil {
				t.Fatal(err)
			}
			if err := tx.Create(&model.User{ID: "owner", Username: "owner", Role: model.UserRoleUser, Status: model.UserStatusActive}).Error; err != nil {
				t.Fatal(err)
			}
			if err := tx.Create(&model.AuthSession{ID: "history", UserID: "owner", TokenHash: auth.HashToken("sample"), ExpiresAt: time.Now().Add(time.Hour)}).Error; err != nil {
				t.Fatal(err)
			}
			start := time.Date(2026, 2, 1, 9, 15, 0, 123456000, time.UTC)
			var tasks []model.Task
			for i := 0; i < 106; i++ {
				// ID 与创建时间反向排列，每三条同一时间，页边界会穿过时间相同的任务。
				result := `{"video":{"resourceId":"clip","url":"/api/resources/clip/file"}}`
				if i%3 == 0 {
					result = `{"video":{"storageKey":"resource:clip","dataUrl":""}}`
				} else if i%3 == 1 {
					result = `{"video":{"resourceId":"clip"}}`
				}
				tasks = append(tasks, model.Task{
					ID: fmt.Sprintf("id-%03d", i), UserID: "owner", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded,
					CreatedAt: start.Add(-time.Duration(i/3) * time.Second), ResultJSON: result,
				})
			}
			tasks = append(tasks,
				model.Task{ID: "someone-else", UserID: "other", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded},
				model.Task{ID: "another-board", UserID: "owner", ProjectID: "other", Type: "canvas_video", Status: model.TaskStatusSucceeded},
				model.Task{ID: "failed", UserID: "owner", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusFailed},
				model.Task{ID: "generating", UserID: "owner", ProjectID: "board", Type: "canvas_image", Status: model.TaskStatusRunning},
			)
			if err := tx.Create(&tasks).Error; err != nil {
				t.Fatal(err)
			}
			svc := service.New(repository.New(tx), t.TempDir())
			defer svc.Close()
			router := gin.New()
			registerTaskReadRoutes(router.Group("/api"), svc)
			getTask := func(path string, want int, data any) {
				t.Helper()
				rec := profileRequest(router, http.MethodGet, path, "", "history.sample")
				var envelope struct {
					Code int
					Data json.RawMessage
				}
				if rec.Code != want || json.Unmarshal(rec.Body.Bytes(), &envelope) != nil || (envelope.Code == 0) != (want == 200) {
					t.Fatalf("unexpected history response %d: %.300s", rec.Code, rec.Body.String())
				}
				if data != nil {
					if err := json.Unmarshal(envelope.Data, data); err != nil {
						t.Fatal(err)
					}
				}
			}
			get := func(query string, want int, data any) {
				t.Helper()
				getTask("/api/tasks?"+query, want, data)
			}
			var legacy []service.TaskSummary
			get("projectId=board&pageSize=30", 200, &legacy)
			if len(legacy) != 30 {
				t.Fatalf("expected 30 summaries, got %d", len(legacy))
			}
			const query = "pagination=cursor&projectId=board&pageSize=29&videoResultsOnly=true"
			cursor := ""
			seen := map[string]bool{}
			for i := 0; i < 4; i++ {
				var page service.TaskHistoryPage
				get(query+"&cursor="+cursor, 200, &page)
				if len(page.Tasks) != min(29, 106-29*i) || (page.NextCursor == "") != (i == 3) {
					t.Fatalf("unexpected page %d: %d tasks", i, len(page.Tasks))
				}
				for _, task := range page.Tasks {
					if seen[task.ID] || task.PreviewURL != "/api/resources/clip/file" || task.PreviewKind != "video" || task.ProjectID != "board" || task.Type != "canvas_video" || task.Status != model.TaskStatusSucceeded {
						t.Fatalf("duplicate or incorrect task %s", task.ID)
					}
					seen[task.ID] = true
				}
				cursor = page.NextCursor
				if i == 0 {
					if err := tx.Create(&model.Task{ID: "newer", UserID: "owner", ProjectID: "board", Type: "canvas_video", Status: model.TaskStatusSucceeded, CreatedAt: start.Add(time.Hour)}).Error; err != nil {
						t.Fatal(err)
					}
				}
			}
			var active service.TaskHistoryPage
			get("pagination=cursor&activeOnly=true", 200, &active)
			if len(active.Tasks) != 1 || active.Tasks[0].ID != "generating" {
				t.Fatal("active status filter was lost")
			}

			const activeCanvas = "/api/tasks/active-summary?projectId=queue"
			queue := []model.Task{
				{ID: "agent-step", UserID: "owner", ProjectID: "queue", Status: model.TaskStatusRunning, Operation: "cloud_agent_step", UpdatedAt: start.Add(time.Hour)},
				{ID: "foreign-queued", UserID: "other", ProjectID: "queue", Status: model.TaskStatusQueued, UpdatedAt: start.Add(time.Hour)},
				{ID: "cancelled", UserID: "owner", ProjectID: "queue", Status: model.TaskStatusCancelled, UpdatedAt: start.Add(time.Hour)},
			}
			for i := range 36 {
				status := model.TaskStatusQueued
				if i%2 == 0 {
					status = model.TaskStatusRunning
				}
				queue = append(queue, model.Task{ID: fmt.Sprintf("active-%02d", i), UserID: "owner", ProjectID: "queue", Type: "canvas_image", Status: status, UpdatedAt: start.Add(time.Duration(i) * time.Second)})
			}
			if err := tx.Create(&queue).Error; err != nil {
				t.Fatal(err)
			}
			var summary struct {
				Total int                   `json:"total"`
				Tasks []service.TaskSummary `json:"tasks"`
			}
			getTask(activeCanvas, 200, &summary)
			if summary.Total != 36 || len(summary.Tasks) != 5 || summary.Tasks[0].ID != "active-35" || summary.Tasks[4].ID != "active-31" {
				t.Fatalf("unexpected active canvas summary: %+v", summary)
			}
			if err := tx.Model(&model.Task{}).Where("id = ?", "active-35").Update("status", model.TaskStatusSucceeded).Error; err != nil {
				t.Fatal(err)
			}
			getTask(activeCanvas, 200, &summary)
			if summary.Total != 35 || len(summary.Tasks) != 5 || summary.Tasks[4].ID != "active-30" {
				t.Fatalf("active canvas summary did not replace the finished task: %+v", summary)
			}
			getTask("/api/tasks/active-summary?projectId=empty", 200, &summary)
			if summary.Total != 0 || summary.Tasks == nil || len(summary.Tasks) != 0 {
				t.Fatalf("unexpected empty canvas summary: %+v", summary)
			}
			getTask("/api/tasks/active-summary", 400, nil)

			for _, item := range []any{
				&model.Task{ID: "photos", UserID: "owner", ProjectID: "gallery", Type: "canvas_image", Status: model.TaskStatusSucceeded, CreatedAt: start,
					ResultJSON: `{"images":[{"resourceId":"one"},{"url":"https://cdn.invalid/expired"},{"storageKey":"resource:two"},{"resourceId":"archived"},{"resourceId":"foreign"},{"resourceId":"pending"},{"resourceId":"deleted"},{"resourceId":"ambiguous"}]}`},
				&model.Task{ID: "movie", UserID: "owner", ProjectID: "gallery", Type: "canvas_video", Status: model.TaskStatusSucceeded, CreatedAt: start,
					ResultJSON: `{"video":{"url":"https://cdn.invalid/expired","storageKey":"resource:clip","posterUrl":"https://cdn.invalid/poster"}}`},
				&model.Task{ID: "gone", UserID: "owner", ProjectID: "gallery", Type: "canvas_video", Status: model.TaskStatusSucceeded, CreatedAt: start, ResultJSON: `{"video":{"url":"https://cdn.invalid/missing"}}`},
				&model.Task{ID: "other-owner", UserID: "other", ProjectID: "gallery", Type: "canvas_image", Status: model.TaskStatusSucceeded, CreatedAt: start},
				&model.Task{ID: "unsuccessful", UserID: "owner", ProjectID: "gallery", Type: "canvas_image", Status: model.TaskStatusFailed, CreatedAt: start},
				&model.Task{ID: "text", UserID: "owner", ProjectID: "gallery", Type: "canvas_text", Status: model.TaskStatusSucceeded, CreatedAt: start},
				&model.Asset{ID: "invalid-payload", UserID: "owner", Kind: "image", PayloadJSON: "{"},
				&model.Asset{ID: "ambiguous-copy", UserID: "owner", Kind: "image", PayloadJSON: `{"data":{"storageKey":"resource:ambiguous"},"metadata":{"taskId":"photos"}}`},
				&model.AssetVersion{ID: "current", AssetID: "asset-two", Version: 1},
				&model.AssetRepresentation{ID: "repr", TaskID: "photos", AssetVersionID: "current", ResourceID: "two", Role: "output"},
			} {
				if err := tx.Create(item).Error; err != nil {
					t.Fatal(err)
				}
			}
			for _, id := range []string{"one", "two", "archived", "foreign", "pending", "deleted", "ambiguous", "clip"} {
				taskID, kind := "photos", "image"
				if id == "clip" {
					taskID, kind = "movie", "video"
				}
				file := model.Resource{ID: id, UserID: "owner", Kind: kind, Status: model.ResourceStatusReady}
				if id == "pending" {
					file.Status = model.ResourceStatusPending
				} else if id == "foreign" {
					file.UserID = "other"
				}
				if err := tx.Create(&file).Error; err != nil {
					t.Fatal(err)
				}
				if id == "deleted" {
					continue
				}
				asset := model.Asset{ID: "asset-" + id, UserID: "owner", Kind: kind}
				if id == "archived" {
					asset.Status = model.AssetVersionStatusArchived
				} else if id == "two" {
					taskID = "" // 由版本表现确立关联。
					asset.PrimaryVersionID = "current"
				}
				asset.PayloadJSON = fmt.Sprintf(`{"data":{"storageKey":"resource:%s"},"metadata":{"taskId":"%s"}}`, id, taskID)
				if err := tx.Create(&asset).Error; err != nil {
					t.Fatal(err)
				}
			}
			const media = "pagination=cursor&projectId=gallery&mediaResultsOnly=true&pageSize=2"
			var first, second, history service.TaskHistoryPage
			get(media, 200, &first)
			if len(first.Tasks) != 2 || first.NextCursor == "" || first.Tasks[0].ID != "photos" || first.Tasks[1].ID != "movie" {
				t.Fatalf("unexpected media page: %+v", first)
			}
			get("pagination=cursor&projectId=gallery", 200, &history)
			if len(history.Tasks) != 5 {
				t.Fatalf("regular history missing tasks: %+v", history)
			}
			for _, page := range []service.TaskHistoryPage{first, history} {
				for _, task := range page.Tasks {
					items := task.ArchivedOutputs
					switch task.ID {
					case "photos":
						if len(items) != 2 || items[0].ResourceID != "one" || items[0].OutputIndex != 0 || items[1].ResourceID != "two" || items[1].OutputIndex != 2 || items[1].MediaType != "image" {
							t.Fatalf("wrong original image positions: %+v", items)
						}
					case "movie":
						if len(items) != 1 || items[0].ResourceID != "clip" || items[0].MediaType != "video" || task.PreviewURL != "/api/resources/clip/file" {
							t.Fatalf("missing movie output: %+v", task)
						}
					default:
						if len(items) != 0 {
							t.Fatalf("unavailable outputs must not appear: %+v", items)
						}
					}
				}
			}
			get(media+"&cursor="+first.NextCursor, 200, &second)
			if len(second.Tasks) != 1 || second.Tasks[0].ID != "gone" || second.NextCursor != "" || second.Tasks[0].PreviewURL != "" || first.Tasks[1].PreviewPosterURL != "" {
				t.Fatalf("unexpected media continuation or temporary URL: %+v", second)
			}
			for _, invalid := range []string{
				"pagination=cursor&cursor=bad", "pagination=cursor&pageSize=101", "pagination=cursor&videoResultsOnly=true", query + "&activeOnly=true", "pagination=invalid", "cursor=invalid",
				"mediaResultsOnly=true", "pagination=cursor&mediaResultsOnly=true", "pagination=cursor&mediaResultsOnly=invalid", media + "&activeOnly=true", media + "&videoResultsOnly=true", media + "&workbenchKind=image",
			} {
				get(invalid, 400, nil)
			}
		})
	}
}
