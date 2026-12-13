package app

import (
	"encoding/json"
	"fmt"
	"strings"

	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

func canvasTarget(metadata map[string]any, kind string) (*model.CanvasTargetRef, error) {
	if kind != "image" && kind != "video" {
		return nil, nil
	}
	root, exists := metadata["creationRootId"]
	if !exists {
		return nil, nil
	}
	read := func(key string) string { v, _ := metadata[key].(string); return strings.TrimSpace(v) }
	ref := model.CanvasTargetRef{Kind: kind, RootID: read("creationRootId"), Title: read("creationTitle"), ParentRootID: read("creationParentRootId"), EpisodeID: read("creationEpisodeId"), RowKey: read("creationRowKey")}
	if root == nil || !validTarget(ref) {
		return nil, BadAuthRequest("画布创作目标无效")
	}
	if ref.RowKey != "" {
		var parts []string
		if !strings.HasPrefix(ref.RowKey, "row:") || json.Unmarshal([]byte(ref.RowKey[4:]), &parts) != nil || len(parts) != 2 || parts[0] == "" || parts[1] == "" {
			return nil, BadAuthRequest("分镜行标识无效")
		}
		ref.RowKey = rowIdentity(parts[0], parts[1])
	}
	return &ref, nil
}

// 新结果只继承明确的分镜行或首帧归属，普通参考连线不参与匹配。
func (b *shotBook) initialShot(ref model.CanvasTargetRef) (string, error) {
	if ref.RowKey != "" {
		var pair [2]string
		if err := json.Unmarshal([]byte(ref.RowKey[4:]), &pair); err != nil {
			return "", err
		}
		ep := 0
		for _, sh := range b.shots {
			if sh.CanvasID != b.canvas || sh.RowKey == "" {
				continue
			}
			if sh.RowKey == ref.RowKey {
				return sh.ID, nil
			}
			var other [2]string
			if err := json.Unmarshal([]byte(sh.RowKey[4:]), &other); err != nil {
				return "", err
			}
			if other[0] == pair[0] {
				ep = sh.Episode
			}
		}
		if ep > 0 {
			sh, err := b.create(ep, 0, "", ref.RowKey)
			return sh.ID, err
		}
	}
	if ref.Kind == "video" && ref.ParentRootID != "" {
		parents, err := b.repo.CanvasTargets(b.owner, b.canvas, []string{ref.ParentRootID})
		if err != nil {
			return "", err
		}
		for _, p := range parents {
			if p.Kind == "image" && p.ShotID != "" {
				return p.ShotID, nil
			}
		}
	}
	if ref.EpisodeID != "" && b.project != "" {
		ep, err := b.repo.DramaEpisode(b.project, ref.EpisodeID)
		if err != nil {
			return "", err
		}
		sh, err := b.create(ep.Number, 0, "", ref.RowKey)
		return sh.ID, err
	}
	return "", nil
}

// 目标登记和订单预扣共享事务。报价、提交失败或相同请求重放不会增加抽数。
func recordCanvasTarget(tx *repository.Repository, task *model.Task, order *model.BillingOrder) error {
	b, err := openShotBook(tx, task.UserID, task.ProjectID, true)
	if err != nil {
		return err
	}
	ref := *order.CanvasTarget
	target, fresh, err := b.target(ref)
	if err != nil {
		return err
	}
	if fresh {
		target.ShotID, err = b.initialShot(ref)
		if err != nil {
			return err
		}
		if err = tx.SaveCanvasCreation(&target); err != nil {
			return err
		}
	}
	order.CanvasCreationID = target.ID
	if target.ShotID != "" {
		shot, err := b.find(target.ShotID)
		if err != nil {
			return err
		}
		order.TeamShotID, order.TeamShotTitle = shot.ID, strings.TrimSpace(shot.Code+" "+shot.Title)
	} else if !strings.HasPrefix(order.TeamShotID, "row:") && !strings.HasPrefix(order.TeamShotID, "code:") {
		order.TeamShotID = target.ID
		order.TeamShotTitle = strings.TrimSpace(fmt.Sprintf("A%03d %s", target.Number, target.Title))
	}
	return nil
}
