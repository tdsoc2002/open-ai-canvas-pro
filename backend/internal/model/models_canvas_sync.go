package model

import "time"

type CanvasEditProof struct {
	NodeID    string `json:"nodeId"`
	SessionID string `json:"sessionId"`
	Token     string `json:"token"`
}

// One row per node is replaced only while holding the parent canvas row lock.
type CanvasEditLease struct {
	UserID    string    `json:"-" gorm:"primaryKey;size:36"`
	CanvasID  string    `json:"-" gorm:"primaryKey;size:80"`
	NodeID    string    `json:"nodeId" gorm:"primaryKey;size:160"`
	SessionID string    `json:"sessionId" gorm:"size:160"`
	Token     string    `json:"-" gorm:"size:80"`
	ExpiresAt time.Time `json:"expiresAt" gorm:"index"`
}

// CanvasMutationReceipt makes a client retry observable without making the
// canvas document carry an ever-growing list of request IDs. The receipt is a
// recovery hint; the mutation itself remains idempotent because applying the
// same desired values is a no-op.
type CanvasMutationReceipt struct {
	ID            string    `json:"id" gorm:"primaryKey;size:80"`
	UserID        string    `json:"userId" gorm:"index;size:36;uniqueIndex:idx_canvas_mutation_receipt_identity,priority:1"`
	CanvasID      string    `json:"canvasId" gorm:"index;size:80;uniqueIndex:idx_canvas_mutation_receipt_identity,priority:2"`
	MutationID    string    `json:"mutationId" gorm:"size:160;uniqueIndex:idx_canvas_mutation_receipt_identity,priority:3"`
	PayloadDigest string    `json:"payloadDigest" gorm:"size:64;index"`
	ResultJSON    string    `json:"resultJson" gorm:"type:text"`
	Revision      int64     `json:"revision"`
	CreatedAt     time.Time `json:"createdAt" gorm:"index"`
}

type CanvasDeliveryStatus struct {
	State    string `json:"state"`
	Reason   string `json:"reason,omitempty"`
	Revision int64  `json:"revision"`
}

// CanvasTaskDelivery 记录归档后的画布交付，不保存文件地址、画布正文或上游请求。
type CanvasTaskDelivery struct {
	TaskID        string `gorm:"primaryKey;size:36"`
	UserID        string `gorm:"not null;size:36"`
	CanvasID      string `gorm:"not null;size:80"`
	NodeID        string `gorm:"not null;size:160"`
	State         string `gorm:"not null;size:16;index:idx_canvas_delivery_due,priority:1"`
	Reason        string `gorm:"size:48"`
	Revision      int64
	Attempts      int
	NextAttemptAt time.Time `gorm:"index:idx_canvas_delivery_due,priority:2"`
	CreatedAt     time.Time
	UpdatedAt     time.Time
}

const (
	CanvasDeliveryPending     = "pending"
	CanvasDeliveryConfirmed   = "confirmed"
	CanvasDeliveryRecoverable = "recoverable"
	CanvasDeliveryUnavailable = "unavailable"
)
