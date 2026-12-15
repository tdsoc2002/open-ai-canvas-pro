package repository

import (
	"context"
	"database/sql"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
)

// TeamCostFilter 只接受 service 已授权的空间和成员范围。
type TeamCostFilter struct {
	TeamIDs                                                           []string
	From, Until                                                       time.Time
	UserID, CanvasID, ShotID, Source, Model, Capability, Status, View string
	CanvasIDs                                                         []string
	FolderID                                                          string
	ByCreation, NoFolder, NoShot                                      bool
}

type TeamCostTotals struct {
	Orders        int64 `json:"orders"`
	Draws         int64 `json:"draws"`
	SettledDraws  int64 `json:"settledDraws"`
	ImageDraws    int64 `json:"imageDraws"`
	VideoDraws    int64 `json:"videoDraws"`
	SettledImages int64 `json:"settledImages"`
	SettledVideos int64 `json:"settledVideos"`
	Refunds       int64 `json:"refunds"`
	Pending       int64 `json:"pending"`
	Charged       int64 `json:"charged"`
	Held          int64 `json:"held"`
	Released      int64 `json:"released"`
	Reserved      int64 `json:"reserved"`
	Images        int64 `json:"images"`
	Videos        int64 `json:"videos"`
	Texts         int64 `json:"texts"`
	Audios        int64 `json:"audios"`
}

// 汇总、分组、订单要读同一时点的数据，避免导出期间在途订单结算造成各页金额不同。
func (r *Repository) ReadTeamCostSnapshot(ctx context.Context, fn func(*Repository) error) error {
	return r.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return fn(New(tx))
	}, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
}

type TeamCostGroup struct {
	TeamCostTotals
	TeamID   string `json:"teamId,omitempty"`
	TeamName string `json:"teamName,omitempty"`
	UserID   string `json:"userId,omitempty"`
	Member   string `json:"member,omitempty"`
	Source   string `json:"source,omitempty"`
	CanvasID string `json:"canvasId,omitempty"`
	Canvas   string `json:"canvas,omitempty"`
	FolderID string `json:"folderId,omitempty"`
	Folder   string `json:"folder,omitempty"`
	ShotID   string `json:"shotId,omitempty"`
	Shot     string `json:"shot,omitempty"`
	Model    string `json:"model,omitempty"`
	Day      string `json:"day,omitempty"`
}

type TeamCostOrder struct {
	CanvasAvailable bool       `json:"canvasAvailable"`
	ID              string     `json:"id"`
	TaskID          string     `json:"taskId"`
	TaskStatus      string     `json:"taskStatus"`
	TeamID          string     `json:"teamId"`
	TeamName        string     `json:"teamName"`
	UserID          string     `json:"userId"`
	Member          string     `json:"member"`
	MembershipID    string     `json:"membershipId"`
	Source          string     `json:"source"`
	CanvasID        string     `json:"canvasId"`
	Canvas          string     `json:"canvas"`
	Folder          string     `json:"folder"`
	NodeID          string     `json:"nodeId"`
	CreationID      string     `json:"creationId,omitempty"`
	ShotID          string     `json:"shotId"`
	Shot            string     `json:"shot"`
	Model           string     `json:"model"`
	Capability      string     `json:"capability"`
	Status          string     `json:"status"`
	Reserved        int64      `json:"reserved"`
	Charged         int64      `json:"charged"`
	Released        int64      `json:"released"`
	Held            int64      `json:"held"`
	CreatedAt       time.Time  `json:"createdAt"`
	SettledAt       *time.Time `json:"settledAt"`
	RefundedAt      *time.Time `json:"refundedAt"`
}

func (r *Repository) TeamRetryShot(teamID, canvasID, taskID, capability string) (model.TeamCostAttribution, error) {
	var original model.BillingOrder
	err := r.db.Select("team_shot_id", "team_shot_title", "canvas_creation_id").Where("team_id=? AND team_canvas_id=? AND task_id=? AND capability=?", teamID, canvasID, taskID, capability).Limit(1).Find(&original).Error
	return original.TeamCostAttribution, err
}

const (
	costCharged  = "CASE WHEN o.status = 'settled' THEN o.actual_amount_microcredits ELSE 0 END"
	costReserved = "COALESCE(NULLIF(o.reserved_amount_microcredits,0),o.amount_microcredits)"
	costHeld     = "CASE WHEN o.status IN ('reserved','running','uncertain') THEN " + costReserved + " ELSE 0 END"
	costTime     = "CASE WHEN o.status = 'settled' THEN o.settled_at WHEN o.status = 'refunded' THEN o.refunded_at ELSE o.created_at END"
	costMember   = "COALESCE(NULLIF(u.display_name,''), NULLIF(u.username,''), o.user_id) || CASE WHEN m.id IS NULL THEN '（已离队）' ELSE '' END"
	costCanvas   = "CASE WHEN o.team_source = 'create' THEN '未关联画布' WHEN o.team_source <> 'canvas' THEN '历史归属未知' WHEN c.id IS NULL THEN COALESCE(NULLIF(o.team_canvas_title,''),o.team_canvas_id) || '（已删除）' ELSE COALESCE(NULLIF(c.title,''),o.team_canvas_id) END"
	costTotals   = `COUNT(*) AS orders,
		COUNT(CASE WHEN o.capability IN ('image','video') THEN 1 END) AS draws,
		COUNT(CASE WHEN o.status='settled' AND o.capability IN ('image','video') THEN 1 END) AS settled_draws,
		COUNT(CASE WHEN o.capability='image' THEN 1 END) AS image_draws,
		COUNT(CASE WHEN o.capability='video' THEN 1 END) AS video_draws,
		COUNT(CASE WHEN o.status='settled' AND o.capability='image' THEN 1 END) AS settled_images,
		COUNT(CASE WHEN o.status='settled' AND o.capability='video' THEN 1 END) AS settled_videos,
		COUNT(CASE WHEN o.status='refunded' THEN 1 END) AS refunds,
		COUNT(CASE WHEN o.status IN ('reserved','running','uncertain') THEN 1 END) AS pending,
		COALESCE(SUM(` + costCharged + `),0) AS charged,
		COALESCE(SUM(` + costHeld + `),0) AS held,
		COALESCE(SUM(` + costReserved + `),0) AS reserved,
		COALESCE(SUM(o.refunded_amount_microcredits),0) AS released,
		COALESCE(SUM(CASE WHEN o.capability='image' THEN ` + costCharged + ` ELSE 0 END),0) AS images,
		COALESCE(SUM(CASE WHEN o.capability='video' THEN ` + costCharged + ` ELSE 0 END),0) AS videos,
		COALESCE(SUM(CASE WHEN o.capability='text' THEN ` + costCharged + ` ELSE 0 END),0) AS texts,
		COALESCE(SUM(CASE WHEN o.capability='audio' THEN ` + costCharged + ` ELSE 0 END),0) AS audios`
)

func (f TeamCostFilter) timeColumn() string {
	if f.ByCreation {
		return "o.created_at"
	}
	return costTime
}

func (r *Repository) teamCostDay(f TeamCostFilter) string {
	stamp := "(" + f.timeColumn() + ")"
	if r.Dialect() == "postgres" {
		return "to_char(" + stamp + " AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')"
	}
	// SQLite 存在不同时区偏移的时间文本。按秒截断以避免午夜前 0.5ms 被日期函数进位。
	seconds := "substr(" + stamp + ",1,19) || CASE WHEN substr(" + stamp + ",-6,1) IN ('+','-') THEN substr(" + stamp + ",-6) ELSE '' END"
	return "date(" + seconds + ", '+8 hours')"
}

func (r *Repository) teamCosts(ctx context.Context, f TeamCostFilter) *gorm.DB {
	q := r.db.WithContext(ctx).Table("billing_orders AS o").Where("o.team_id IN ?", f.TeamIDs)
	if !f.From.IsZero() {
		if r.Dialect() == "sqlite" {
			q = q.Where(r.teamCostDay(f)+" BETWEEN ? AND ?", f.From.Format(time.DateOnly), f.Until.AddDate(0, 0, -1).Format(time.DateOnly))
		} else if f.ByCreation {
			q = q.Where("o.created_at >= ? AND o.created_at < ?", f.From.UTC(), f.Until.UTC())
		} else {
			from, until := f.From.UTC(), f.Until.UTC()
			q = q.Where(`(o.status='settled' AND o.settled_at >= ? AND o.settled_at < ?)
				OR (o.status='refunded' AND o.refunded_at >= ? AND o.refunded_at < ?)
				OR (o.status IN ('reserved','running','uncertain') AND o.created_at >= ? AND o.created_at < ?)`, from, until, from, until, from, until)
		}
	}
	if f.UserID != "" {
		q = q.Where("o.user_id = ?", f.UserID)
	}
	if f.CanvasID != "" {
		q = q.Where("o.team_canvas_id = ?", f.CanvasID)
	}
	if f.FolderID != "" || f.NoFolder {
		q = q.Where("COALESCE((SELECT p.folder_id FROM canvas_projects p WHERE p.id=o.team_canvas_id AND p.user_id=('t:' || o.team_id)),'') = ?", f.FolderID)
	}
	if len(f.CanvasIDs) > 0 {
		q = q.Where("o.team_canvas_id IN ?", f.CanvasIDs)
	}
	if f.Source == "unknown" {
		q = q.Where("o.team_source = ''")
	} else if f.Source != "" {
		q = q.Where("o.team_source = ?", f.Source)
	}
	if f.ShotID != "" || f.NoShot {
		q = q.Where("o.team_shot_id = ?", f.ShotID)
	}
	if f.Model != "" {
		q = q.Where("o.model = ?", f.Model)
	}
	if f.Capability != "" {
		q = q.Where("o.capability = ?", f.Capability)
	}
	if f.Status != "" {
		q = q.Where("o.status = ?", f.Status)
	}
	return q
}

func teamCostNames(q *gorm.DB) *gorm.DB {
	return q.Joins("LEFT JOIN teams g ON g.id = o.team_id").
		Joins("LEFT JOIN users u ON u.id = o.user_id").
		Joins("LEFT JOIN team_memberships m ON m.team_id=o.team_id AND m.user_id=o.user_id AND m.status='active'").
		Joins("LEFT JOIN canvas_projects c ON c.id=o.team_canvas_id AND c.user_id=('t:' || o.team_id)").
		Joins("LEFT JOIN canvas_folders f ON f.id=c.folder_id AND f.user_id=c.user_id")
}

func (r *Repository) TeamCostSummary(ctx context.Context, f TeamCostFilter) (TeamCostTotals, error) {
	var totals TeamCostTotals
	err := r.teamCosts(ctx, f).Select(costTotals).Scan(&totals).Error
	return totals, err
}

func (r *Repository) TeamCostGroups(ctx context.Context, f TeamCostFilter) ([]TeamCostGroup, error) {
	q := r.teamCosts(ctx, f)
	fields, group := "", ""
	switch f.View {
	case "cards":
		fields, group = "o.team_canvas_id AS canvas_id", "o.team_canvas_id"
	case "models":
		fields, group = "o.model", "o.model"
	case "days":
		day := r.teamCostDay(f)
		fields, group = day+" AS day", day
		q = q.Order("day DESC")
	case "members":
		q = teamCostNames(q)
		fields, group = "o.user_id, MAX("+costMember+") AS member", "o.user_id"
	default:
		q = teamCostNames(q)
		fields, group = "o.team_id, MAX(g.name) AS team_name", "o.team_id"
		if f.View == "folders" {
			fields += ", COALESCE(c.folder_id,'') AS folder_id, COALESCE(MAX(f.name),'无当前文件夹') AS folder"
			group += ", COALESCE(c.folder_id,'')"
		} else {
			fields += ", o.team_canvas_id AS canvas_id, o.team_source AS source, MAX(" + costCanvas + ") AS canvas"
			group += ", o.team_canvas_id, o.team_source"
			if f.View == "shots" {
				fields += ", o.team_shot_id AS shot_id, MAX(o.team_shot_title) AS shot"
				group += ", o.team_shot_id"
			}
			if f.View == "matrix" {
				fields += ", o.user_id, MAX(" + costMember + ") AS member"
				group += ", o.user_id"
			}
		}
	}
	rows := []TeamCostGroup{}
	err := q.Select(fields + ", " + costTotals).Group(group).Order("charged DESC, orders DESC").Scan(&rows).Error
	return rows, err
}

// 导出和分页使用同一个投影。以订单为主表，不从当前任务反查最后一次扣费。
func (r *Repository) ReadTeamCostOrders(ctx context.Context, f TeamCostFilter, offset, limit int, visit func(TeamCostOrder) error) error {
	q := teamCostNames(r.teamCosts(ctx, f)).
		Joins("LEFT JOIN tasks t ON t.id=o.task_id AND t.user_id=('t:' || o.team_id)").
		Select(`o.id,o.task_id,t.status AS task_status,c.id IS NOT NULL AS canvas_available,o.team_id,g.name AS team_name,o.user_id,o.membership_id,` + costMember + ` AS member,
		o.team_source AS source, o.team_canvas_id AS canvas_id, COALESCE(NULLIF(o.team_canvas_title,''),` + costCanvas + `) AS canvas, f.name AS folder,
		o.team_node_id AS node_id, o.canvas_creation_id AS creation_id, o.team_shot_id AS shot_id, o.team_shot_title AS shot,
		o.model,o.capability,o.status,` + costReserved + ` AS reserved,` + costCharged + ` AS charged,
		o.refunded_amount_microcredits AS released,` + costHeld + ` AS held,o.created_at,o.settled_at,o.refunded_at`).
		Order(f.timeColumn() + " DESC, o.id DESC")
	if limit > 0 {
		q = q.Limit(limit).Offset(offset)
	}
	rows, err := q.Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var order TeamCostOrder
		if err := q.ScanRows(rows, &order); err != nil {
			return err
		}
		if err := visit(order); err != nil {
			return err
		}
	}
	return rows.Err()
}
