package repository

import (
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

func (r *Repository) LockShotProject(owner, id string) error {
	result := r.db.Model(&model.Project{}).Where("user_id=? AND id=?", owner, id).UpdateColumn("id", gorm.Expr("id"))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (r *Repository) CanvasShots(owner, scope string) ([]model.CanvasShot, error) {
	rows := []model.CanvasShot{}
	err := r.db.Where("owner_key=? AND scope=?", owner, scope).Order("episode,number,supplement").Find(&rows).Error
	return rows, err
}

func (r *Repository) SaveCanvasShot(shot *model.CanvasShot) error {
	return r.db.Save(shot).Error
}

func (r *Repository) SaveCanvasCreation(item *model.CanvasCreation) error {
	return r.db.Save(item).Error
}

func (r *Repository) CanvasTargets(owner, canvas string, roots []string) ([]model.CanvasCreation, error) {
	rows := []model.CanvasCreation{}
	q := r.db.Where("owner_key=? AND canvas_id=?", owner, canvas)
	if len(roots) > 0 {
		q = q.Where("root_id IN ?", roots)
	}
	err := q.Order("number").Find(&rows).Error
	return rows, err
}

func (r *Repository) NextCanvasAssetNumber(owner, canvas string) (int, error) {
	var n int
	err := r.db.Model(&model.CanvasCreation{}).Where("owner_key=? AND canvas_id=?", owner, canvas).Select("COALESCE(MAX(number),0)+1").Scan(&n).Error
	return n, err
}

// 关联同一作品下其他画布的镜头时，只加载该作品中已归组的目标。
func (r *Repository) ShotTargets(owner, canvas, scope string) ([]model.CanvasCreation, error) {
	rows := []model.CanvasCreation{}
	shots := r.db.Model(&model.CanvasShot{}).Select("id").Where("owner_key=? AND scope=?", owner, scope)
	err := r.db.Where("owner_key=? AND (canvas_id=? OR shot_id IN (?))", owner, canvas, shots).Order("canvas_id,number").Find(&rows).Error
	return rows, err
}

type CanvasDrawTotals struct {
	CreationID string `json:"creationId"`
	Draws      int64  `json:"draws"`
	Settled    int64  `json:"settled"`
	Refunded   int64  `json:"refunded"`
	Charged    int64  `json:"charged"`
}
type CanvasDraw struct {
	ID        string    `json:"id"`
	Member    string    `json:"member"`
	Model     string    `json:"model"`
	Status    string    `json:"status"`
	Charged   int64     `json:"charged"`
	CreatedAt time.Time `json:"createdAt"`
}

func (r *Repository) canvasDraws(owner, canvas, scope, user string) *gorm.DB {
	shots := r.db.Model(&model.CanvasShot{}).Select("id").Where("owner_key=? AND scope=?", owner, scope)
	q := r.db.Table("billing_orders AS o").Joins("JOIN canvas_creations a ON a.id=o.canvas_creation_id AND a.canvas_id=o.team_canvas_id").
		Where("a.owner_key=? AND (a.canvas_id=? OR a.shot_id IN (?)) AND o.capability IN ('image','video')", owner, canvas, shots)
	team, isTeam := model.TeamIDFromContentKey(owner)
	if !isTeam {
		team = ""
	}
	q = q.Where("o.team_id=?", team)
	if user != "" {
		q = q.Where("o.user_id=?", user)
	}
	return q
}
func (r *Repository) CanvasDrawTotals(owner, canvas, scope, user string) ([]CanvasDrawTotals, error) {
	rows := []CanvasDrawTotals{}
	err := r.canvasDraws(owner, canvas, scope, user).Select("a.id AS creation_id,COUNT(*) AS draws, COUNT(CASE WHEN o.status='settled' THEN 1 END) AS settled, COUNT(CASE WHEN o.status='refunded' THEN 1 END) AS refunded, SUM(" + costCharged + ") AS charged").Group("a.id").Scan(&rows).Error
	return rows, err
}
func (r *Repository) CanvasDrawHistory(owner, canvas, scope, user, id string, page int) ([]CanvasDraw, error) {
	rows := []CanvasDraw{}
	err := r.canvasDraws(owner, canvas, scope, user).Where("a.id=?", id).
		Joins("LEFT JOIN users u ON u.id=o.user_id").
		Select("o.id,COALESCE(NULLIF(u.display_name,''),NULLIF(u.username,''),o.user_id) AS member,o.model,o.status,o.created_at," + costCharged + " AS charged").Order("o.created_at DESC,o.id DESC").Offset((page - 1) * 20).Limit(20).Scan(&rows).Error
	return rows, err
}
