package model

// 镜号在作品内唯一。无关联作品的画布独占一个编号空间。
type CanvasShot struct {
	ID         string `json:"id" gorm:"primaryKey;size:36"`
	OwnerKey   string `json:"-" gorm:"size:64;uniqueIndex:idx_canvas_shot_code,priority:1"`
	Scope      string `json:"-" gorm:"size:96;uniqueIndex:idx_canvas_shot_code,priority:2"`
	CanvasID   string `json:"canvasId" gorm:"size:80"`
	Episode    int    `json:"episode" gorm:"uniqueIndex:idx_canvas_shot_code,priority:3"`
	Number     int    `json:"number" gorm:"uniqueIndex:idx_canvas_shot_code,priority:4"`
	Supplement int    `json:"supplement" gorm:"uniqueIndex:idx_canvas_shot_code,priority:5"`
	Code       string `json:"code" gorm:"size:64"`
	Title      string `json:"title" gorm:"size:120"`
	RowKey     string `json:"rowKey,omitempty" gorm:"size:512"`
}

type CanvasCreation struct {
	ID       string `json:"id" gorm:"primaryKey;size:36"`
	OwnerKey string `json:"-" gorm:"size:64;uniqueIndex:idx_canvas_target,priority:1"`
	CanvasID string `json:"canvasId" gorm:"size:80;uniqueIndex:idx_canvas_target,priority:2"`
	RootID   string `json:"rootId" gorm:"size:256;uniqueIndex:idx_canvas_target,priority:3"`
	Kind     string `json:"kind" gorm:"size:12;uniqueIndex:idx_canvas_target,priority:4"`
	Title    string `json:"title" gorm:"size:240"`
	ShotID   string `json:"shotId" gorm:"size:36;index"`
	RowKey   string `json:"rowKey,omitempty" gorm:"size:512"`
	Number   int    `json:"number"`
}

// CanvasTargetRef 仅在下单事务中解析为持久的创作身份。
type CanvasTargetRef struct {
	RootID       string `json:"rootId"`
	Kind         string `json:"kind"`
	Title        string `json:"title"`
	RowKey       string `json:"rowKey"`
	ParentRootID string `json:"parentRootId"`
	EpisodeID    string `json:"episodeId"`
}
