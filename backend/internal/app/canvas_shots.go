package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type CanvasShotChange struct {
	Action  string                  `json:"action"`
	Episode int                     `json:"episode"`
	Title   string                  `json:"title"`
	ShotID  string                  `json:"shotId"`
	TableID string                  `json:"tableId"`
	Targets []model.CanvasTargetRef `json:"targets"`
}

type shotBook struct {
	owner, canvas, scope, project string
	shots                         []model.CanvasShot
	repo                          *repository.Repository
}

func openShotBook(repo *repository.Repository, owner, id string, write bool) (*shotBook, error) {
	if write {
		if err := repo.LockCanvasMutation(owner, id); err != nil {
			return nil, err
		}
	}
	c, err := repo.CanvasProjectMetadataForUser(owner, id)
	if err != nil {
		return nil, err
	}
	b := &shotBook{repo: repo, owner: owner, canvas: id, project: c.ProjectID, scope: "canvas:" + id}
	if c.ProjectID != "" {
		b.scope = "project:" + c.ProjectID
		if write {
			if err = repo.LockShotProject(owner, c.ProjectID); err != nil {
				return nil, err
			}
		} else if _, err = repo.ProjectForUser(owner, c.ProjectID); err != nil {
			return nil, err
		}
	}
	b.shots, err = repo.CanvasShots(owner, b.scope)
	return b, err
}

func (s *Service) CanvasShotReport(ctx context.Context, actor, team, id, creation string, page int) (any, error) {
	owner, user := actor, actor
	if team != "" {
		if err := s.RequireFeature(FeatureCredits); err != nil {
			return nil, err
		}
		m, err := s.requireTeamMember(actor, team, teamContent)
		if err != nil {
			return nil, err
		}
		owner = model.TeamContentKey(team)
		if m.ManagesBudget() {
			user = ""
		}
	}
	var result any
	err := s.repo.ReadTeamCostSnapshot(ctx, func(tx *repository.Repository) error {
		b, err := openShotBook(tx, owner, id, false)
		if err != nil {
			return err
		}
		if creation != "" {
			result, err = tx.CanvasDrawHistory(owner, id, b.scope, user, creation, page)
			return err
		}
		items, err := tx.ShotTargets(owner, id, b.scope)
		if err != nil {
			return err
		}
		totals, err := tx.CanvasDrawTotals(owner, id, b.scope, user)
		if err != nil {
			return err
		}
		result = map[string]any{"shots": b.shots, "targets": items, "totals": totals, "mineOnly": team != "" && user != ""}
		return nil
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("画布或关联作品不存在")
	}
	return result, err
}

func shotLetters(n int) string {
	suffix := ""
	for n > 0 {
		n--
		suffix = string(rune('A'+n%26)) + suffix
		n /= 26
	}
	return suffix
}
func (b *shotBook) create(ep, base int, title, row string) (model.CanvasShot, error) {
	shot := model.CanvasShot{ID: newID(), OwnerKey: b.owner, Scope: b.scope, CanvasID: b.canvas, Episode: ep, Title: title, RowKey: row, Number: base}
	for _, prev := range b.shots {
		if prev.Episode != ep {
			continue
		}
		if base == 0 {
			shot.Number = max(shot.Number, prev.Number)
		} else if prev.Number == base {
			shot.Supplement = max(shot.Supplement, prev.Supplement)
		}
	}
	if base == 0 {
		shot.Number++
	} else {
		shot.Supplement++
	}
	shot.Code = fmt.Sprintf("E%02d-S%03d%s", ep, shot.Number, shotLetters(shot.Supplement))
	if err := b.repo.SaveCanvasShot(&shot); err != nil {
		return shot, err
	}
	b.shots = append(b.shots, shot)
	return shot, nil
}

func (b *shotBook) find(id string) (model.CanvasShot, error) {
	for _, sh := range b.shots {
		if sh.ID == id {
			return sh, nil
		}
	}
	return model.CanvasShot{}, BadAuthRequest("请选择当前作品中的镜头")
}

func (b *shotBook) target(ref model.CanvasTargetRef) (model.CanvasCreation, bool, error) {
	rows, err := b.repo.CanvasTargets(b.owner, b.canvas, []string{ref.RootID})
	if err != nil {
		return model.CanvasCreation{}, false, err
	}
	for _, t := range rows {
		if t.Kind == ref.Kind {
			return t, false, nil
		}
	}
	n, err := b.repo.NextCanvasAssetNumber(b.owner, b.canvas)
	return model.CanvasCreation{ID: newID(), OwnerKey: b.owner, CanvasID: b.canvas, RootID: ref.RootID, Title: ref.Title, Kind: ref.Kind, Number: n, RowKey: ref.RowKey}, true, err
}

func validTarget(t model.CanvasTargetRef) bool {
	return (t.Kind == "image" || t.Kind == "video") && strings.TrimSpace(t.RootID) != "" && len(t.RootID) <= 256 && len(t.ParentRootID) <= 256 && len(t.RowKey) <= 512 && len(t.EpisodeID) <= 80 && utf8.RuneCountInString(t.Title) <= 240
}
func (s *Service) ChangeCanvasShots(ctx context.Context, actor, team, id string, req CanvasShotChange) (any, error) {
	req.Title = strings.TrimSpace(req.Title)
	if utf8.RuneCountInString(req.Title) > 120 || len(req.Targets) > 500 {
		return nil, BadAuthRequest("镜头名称最多 120 字，每次最多选择 500 个目标")
	}
	for _, t := range req.Targets {
		if !validTarget(t) {
			return nil, BadAuthRequest("图片或视频目标无效")
		}
	}
	if team != "" {
		if err := s.RequireFeature(FeatureCredits); err != nil {
			return nil, err
		}
	}
	owner, err := s.WorkspaceContentKey(actor, team)
	if err != nil {
		return nil, err
	}
	var shot model.CanvasShot
	err = s.repo.WithContext(ctx).Transaction(func(tx *repository.Repository) error {
		b, e := openShotBook(tx, owner, id, true)
		if e != nil {
			return e
		}
		if req.Action == "table" || req.Action == "create" {
			if req.Episode < 1 || req.Episode > 9999 {
				return BadAuthRequest("请输入 1 至 9999 的集数")
			}
		}
		switch req.Action {
		case "create":
			shot, e = b.create(req.Episode, 0, req.Title, "")
		case "insert", "assign", "rename":
			shot, e = b.find(req.ShotID)
			if e != nil {
				return e
			}
			if req.Action == "insert" {
				shot, e = b.create(shot.Episode, shot.Number, req.Title, "")
			}
			if req.Action == "rename" {
				if req.Title == "" {
					return BadAuthRequest("请输入镜头名称")
				}
				shot.Title = req.Title
				return tx.SaveCanvasShot(&shot)
			}
		case "detach":
		case "table":
			return b.numberTable(req)
		default:
			return BadAuthRequest("无效的镜头操作")
		}
		if e != nil {
			return e
		}
		if len(req.Targets) == 0 && (req.Action == "assign" || req.Action == "detach") {
			return BadAuthRequest("请选择图片或视频")
		}
		if len(req.Targets) > 0 {
			if err := b.checkTargets(req.Targets); err != nil {
				return err
			}
		}
		for _, ref := range req.Targets {
			t, _, err := b.target(ref)
			if err != nil {
				return err
			}
			// 明确手动归组后，原分镜表重新编号不能覆盖用户的选择。
			t.ShotID, t.RowKey = shot.ID, ""
			if err = tx.SaveCanvasCreation(&t); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, NotFound("画布或关联作品不存在")
	}
	if err != nil {
		return nil, err
	}
	return shot, nil
}

func (b *shotBook) checkTargets(refs []model.CanvasTargetRef) error {
	c, err := b.repo.CanvasProjectForUser(b.owner, b.canvas)
	if err != nil {
		return err
	}
	var doc struct {
		Nodes []struct {
			ID, Type string
			Metadata struct{ CreationRootID, VersionOfNodeID, BatchRootID string }
		}
	}
	if err = json.Unmarshal([]byte(c.PayloadJSON), &doc); err != nil {
		return err
	}
	keys := make(map[[2]string]bool, len(doc.Nodes))
	for _, n := range doc.Nodes {
		root := firstNonEmpty(n.Metadata.CreationRootID, n.Metadata.VersionOfNodeID, n.Metadata.BatchRootID, n.ID)
		keys[[2]string{root, n.Type}] = true
	}
	for _, ref := range refs {
		if !keys[[2]string{ref.RootID, ref.Kind}] {
			return BadAuthRequest("所选目标不在当前画布，请刷新后重试")
		}
	}
	return nil
}

func rowIdentity(table, row string) string {
	raw, _ := json.Marshal([2]string{table, row})
	return "row:" + string(raw)
}
func (b *shotBook) numberTable(req CanvasShotChange) error {
	c, err := b.repo.CanvasProjectForUser(b.owner, b.canvas)
	if err != nil {
		return err
	}
	type row struct {
		ID              string
		PlotDescription string
	}
	type table struct{ Rows []row }
	var doc struct {
		Nodes []struct {
			ID       string
			Metadata struct{ Storyboard, BatchTable table }
		}
	}
	if err = json.Unmarshal([]byte(c.PayloadJSON), &doc); err != nil {
		return err
	}
	var rows []row
	for _, node := range doc.Nodes {
		if node.ID == req.TableID {
			rows = node.Metadata.Storyboard.Rows
			if len(rows) == 0 {
				rows = node.Metadata.BatchTable.Rows
			}
			break
		}
	}
	if len(rows) == 0 {
		return BadAuthRequest("未找到已保存的分镜行，请先保存画布")
	}
	keys := map[string]string{}
	for _, sh := range b.shots {
		if sh.CanvasID == b.canvas && sh.RowKey != "" {
			keys[sh.RowKey] = sh.ID
		}
	}
	for _, r := range rows {
		k := rowIdentity(req.TableID, r.ID)
		if r.ID == "" || len(k) > 512 {
			return BadAuthRequest("分镜行标识无效")
		}
		if keys[k] != "" {
			sh, err := b.find(keys[k])
			if err != nil {
				return err
			}
			if sh.Episode != req.Episode {
				return BadAuthRequest("此表已有其他集的镜号，请沿用原集数")
			}
			continue
		}
		name := []rune(strings.TrimSpace(r.PlotDescription))
		sh, err := b.create(req.Episode, 0, string(name[:min(24, len(name))]), k)
		if err != nil {
			return err
		}
		keys[k] = sh.ID
	}
	items, err := b.repo.CanvasTargets(b.owner, b.canvas, nil)
	if err != nil {
		return err
	}
	for _, t := range items {
		if shot := keys[t.RowKey]; shot != "" && t.ShotID != shot {
			t.ShotID = shot
			if err = b.repo.SaveCanvasCreation(&t); err != nil {
				return err
			}
		}
	}
	return nil
}
