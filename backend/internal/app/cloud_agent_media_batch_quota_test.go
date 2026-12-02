package app

import (
	"context"
	"testing"

	"yingce/backend/internal/model"
)

func TestCloudAgentHistoryStorageDoesNotBlockTerminalMediaBatch(t *testing.T) {
	for _, outcome := range []string{"pending", "succeeded", "submitted_upstream", "cancelled_before_submit"} {
		t.Run(outcome, func(t *testing.T) {
			s, db := agentMediaBatchFixture(t)
			run, state := agentMediaBatchRun(t, s, agentMediaBatchArgs("v1", "v2"), 4)
			if err := s.advanceCloudAgentTool(run, &state); err != nil {
				t.Fatal(err)
			}
			approveAgentMediaDraft(t, s, run.ID)
			if outcome != "pending" {
				if _, err := s.stepCloudAgentMediaBatch(context.Background(), "user", run.ID); err != nil {
					t.Fatal(err)
				}
			}
			run, state = agentMediaBatchState(t, s, run.ID)
			taskID := state.MediaBatch.Items[0].taskID()
			if outcome == "succeeded" || outcome == "submitted_upstream" {
				if err := db.Create(&model.Resource{ID: "batch-output", UserID: "user", Kind: "video", Status: "ready", MimeType: "video/mp4"}).Error; err != nil {
					t.Fatal(err)
				}
				update := map[string]any{"status": model.TaskStatusSucceeded, "result_json": `{"mode":"video","video":{"storageKey":"resource:batch-output"}}`}
				if outcome == "submitted_upstream" {
					update = map[string]any{"status": model.TaskStatusRunning, "provider_request_id": "upstream-batch"}
				}
				if err := db.Model(&model.Task{}).Where("id = ?", taskID).Updates(update).Error; err != nil {
					t.Fatal(err)
				}
			}
			if err := db.Model(&model.AgentStorageUsage{}).Where("user_id = ?", "user").Update("stored_bytes", model.DefaultAgentHistoryMB<<20).Error; err != nil {
				t.Fatal(err)
			}
			if err := s.CancelCloudAgent(context.Background(), "user", run.ID); err != nil {
				t.Fatal(err)
			}
			if outcome == "submitted_upstream" {
				done, err := s.stepCloudAgentMediaBatch(context.Background(), "user", run.ID)
				if err != nil || done {
					t.Fatalf("submitted task must remain in flight: done=%v err=%v", done, err)
				}
				live, err := s.repo.TaskForUser("user", taskID)
				if err != nil || live.Status != model.TaskStatusRunning {
					t.Fatalf("already submitted media was cancelled: %+v %v", live, err)
				}
				run, _ = agentMediaBatchState(t, s, run.ID)
				if !run.CleanupPending {
					t.Fatal("cleanup finished before the upstream task")
				}
				if err := db.Model(&model.Task{}).Where("id = ?", taskID).Updates(map[string]any{"status": model.TaskStatusSucceeded, "result_json": `{"mode":"video","video":{"storageKey":"resource:batch-output"}}`}).Error; err != nil {
					t.Fatal(err)
				}
			}
			done := false
			for attempt := 0; attempt < 4 && !done; attempt++ {
				var err error
				done, err = s.stepCloudAgentMediaBatch(context.Background(), "user", run.ID)
				if err != nil {
					t.Fatalf("terminal batch cleanup: %v", err)
				}
			}
			if !done {
				t.Fatal("terminal batch cleanup did not finish")
			}
			run, state = agentMediaBatchState(t, s, run.ID)
			if run.Status != "cancelled" || run.CleanupPending || state.MediaBatch.Phase != cloudAgentMediaBatchPhaseDone || state.MediaBatch.inFlight() != 0 {
				t.Fatalf("terminal batch still busy: status=%s cleanup=%v batch=%+v", run.Status, run.CleanupPending, state.MediaBatch)
			}
			var leases int64
			if err := db.Model(&model.CloudAgentResourceLease{}).Where("user_id = ? AND run_id = ?", "user", run.ID).Count(&leases).Error; err != nil || leases != 0 {
				t.Fatalf("batch retained leases: count=%d err=%v", leases, err)
			}
			if state.MediaBatch.Items[1].Status != cloudAgentMediaBatchItemCancelled {
				t.Fatal("unsubmitted item did not stop")
			}
			if outcome == "succeeded" || outcome == "submitted_upstream" {
				meta := agentCanvasNode(t, s, "v1")["metadata"].(map[string]any)
				if meta["status"] != "success" || meta["storageKey"] != "resource:batch-output" || state.MediaBatch.Items[0].Status != cloudAgentMediaBatchItemSucceeded {
					t.Fatalf("finished task was not written back: meta=%+v batch=%+v", meta, state.MediaBatch)
				}
			}
			if outcome == "cancelled_before_submit" {
				task, err := s.repo.TaskForUser("user", taskID)
				if err != nil || task.Status != model.TaskStatusCancelled {
					t.Fatalf("unsubmitted task survived stop: %+v %v", task, err)
				}
			}
			req := agentTestRequest()
			req.IdempotencyKey = "continue-after-batch-quota"
			req.Prompt = "继续整理刚才的批次结果"
			if child, err := s.CreateCloudAgentRun("user", req, run.ID); err != nil || child.ParentID != run.ID {
				t.Fatalf("compact terminal batch blocked continuation: child=%+v err=%v", child, err)
			}
		})
	}
}
