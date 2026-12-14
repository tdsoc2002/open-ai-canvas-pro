package app

import (
	"os"
	"testing"
	"time"

	"yingce/backend/internal/model"
)

func TestMediaRecoveryRefundAuthorization(t *testing.T) {
	for _, kind := range []string{"image", "video"} {
		for _, decision := range []string{refundedBillingCharge, refundedBillingWaive} {
			t.Run(kind+"/"+decision, func(t *testing.T) {
				s, db := newMediaRecoveryTestService(t)
				task := seedMediaTask(t, db, providerConfig{})
				task.ProjectID = "canvas"
				task.Type = "canvas_" + kind
				task.InputJSON = `{"mode":"` + kind + `","metadata":{"nodeId":"original"}}`
				now := time.Now()
				order := model.BillingOrder{ID: newID(), TaskID: task.ID, UserID: task.UserID, Status: model.BillingStatusRefunded, IdempotencyKey: newID(), Capability: kind, BillingMode: "fixed", AmountMicrocredits: 200, ReservedAmountMicrocredits: 200, RefundedAmountMicrocredits: 200, RefundedAt: &now}
				cp := &mediaCheckpoint{Mode: kind, StartedAt: now}
				data, mime := mediaTestPNG(t), "image/png"
				if kind == "image" {
					order.BillingMode = "image_usage"
					order.MultiplierBasisPoints = 10000
					order.ImageMaxOutputImages = 2
					order.ImagePricing = &model.ImagePricing{OutputTiers: []model.ImagePriceTier{{MaxPixels: 100, UnitPriceMicrocredits: 100}}}
					cp.ImageReceipt = &imageReceipt{Expected: 2}
				} else {
					var err error
					data, err = os.ReadFile("testdata/rotation-90.mp4")
					if err != nil {
						t.Fatal(err)
					}
					mime = "video/mp4"
				}
				for range 2 {
					name, err := s.stageInlineMedia(data)
					if err != nil {
						t.Fatal(err)
					}
					cp.Items = append(cp.Items, mediaCheckpointItem{TempName: name, MIMEType: mime})
				}
				task.BillingOrderID = order.ID
				logID := newID()
				for _, record := range []any{&model.CanvasProject{ID: "canvas", UserID: task.UserID, Title: "canvas", PayloadJSON: "{}"}, &order, &model.CreditAccount{UserID: task.UserID, AvailableMicrocredits: 900}, &model.ApiCallLog{ID: logID, UserID: task.UserID, TaskID: task.ID}} {
					if err := db.Create(record).Error; err != nil {
						t.Fatal(err)
					}
				}
				if err := db.Save(task).Error; err != nil {
					t.Fatal(err)
				}
				if err := s.saveMediaCheckpoint(task, cp, "local_save"); err != nil {
					t.Fatal(err)
				}
				task.Status = model.TaskStatusFailed
				task.LeaseOwner = ""
				task.LeaseExpiresAt = nil
				if err := db.Save(task).Error; err != nil {
					t.Fatal(err)
				}
				admin := &model.User{ID: "admin", Role: model.UserRoleAdmin}
				if _, err := s.RecoverTaskMedia(task.UserID, task.ID); err == nil {
					t.Fatal("user bypassed refund")
				}
				if _, err := s.AdminRecoverTaskMedia(admin, logID, ""); err == nil {
					t.Fatal("missing decision accepted")
				}
				if _, err := s.AdminRecoverTaskMedia(admin, logID, decision); err != nil {
					t.Fatal(err)
				}
				running, err := s.repo.ClaimNextTask("recovery", time.Minute)
				if err != nil {
					t.Fatal(err)
				}
				if running == nil {
					running, err = s.repo.ClaimNextVideoArchive("recovery", time.Minute)
				}
				if err != nil || running == nil {
					t.Fatal("claim", err)
				}
				result, err := s.resumeTaskMedia(t.Context(), running)
				if err != nil {
					t.Fatal(err)
				}
				detail, err := s.Task(task.UserID, task.ID)
				if err != nil || len(detail.ArchivedOutputs) != 0 {
					t.Fatal("published before completion", err)
				}
				if err := s.finishTaskMediaRecovery(running, result, nil); err != nil {
					t.Fatal(err)
				}
				detail, err = s.Task(task.UserID, task.ID)
				if err != nil || len(detail.ArchivedOutputs) != 2 || detail.Status != model.TaskStatusSucceeded {
					t.Fatal("missing restored outputs", err)
				}
				saved, err := s.repo.BillingOrder(order.ID)
				if err != nil {
					t.Fatal(err)
				}
				want := int64(900)
				if decision == refundedBillingCharge {
					want -= 200
					if saved.Status != model.BillingStatusSettled || saved.ActualAmountMicrocredits != 200 {
						t.Fatal("charge missing")
					}
					if err := s.settleRecoveredBilling(running, ""); err != nil {
						t.Fatal(err)
					}
				} else if saved.Status != model.BillingStatusRefunded {
					t.Fatal("waive changed original order")
				}
				var account model.CreditAccount
				if err := db.First(&account, "user_id=?", task.UserID).Error; err != nil || account.AvailableMicrocredits != want {
					t.Fatal("wrong balance", account.AvailableMicrocredits, err)
				}
			})
		}
	}
}

func TestMediaRecoveryOnlyWritesChangedOutput(t *testing.T) {
	s, db := newMediaRecoveryTestService(t)
	if err := db.Exec("CREATE TRIGGER reject_rewrite BEFORE UPDATE ON task_media_outputs BEGIN SELECT RAISE(ABORT,'duplicate output write'); END").Error; err != nil {
		t.Fatal(err)
	}
	task, body := stageDeliveryMedia(t, s, db, "image", 3, waitingCanvasNode)
	if _, err := s.resumeTaskMedia(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	if err := s.saveTaskCompletionWithinStorageQuota(task, body, nil, false); err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := db.Model(&model.TaskMediaOutput{}).Where("task_id=? AND state=?", task.ID, model.MediaArchived).Count(&count).Error; err != nil || count != 3 {
		t.Fatal("original index incomplete", count, err)
	}
}
