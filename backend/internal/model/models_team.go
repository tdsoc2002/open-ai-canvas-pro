package model

import (
	"strings"
	"time"
)

func TeamContentKey(teamID string) string { return "t:" + teamID }

func TeamIDFromContentKey(key string) (string, bool) { return strings.CutPrefix(key, "t:") }

// Team Agent conversations and internal tasks belong to one membership, not the shared team content owner.
func TeamAgentContentKey(membershipID string) string { return "ta:" + membershipID }

func TeamAgentMembershipID(key string) (string, bool) { return strings.CutPrefix(key, "ta:") }

const (
	TeamActive         = "active"
	TeamOwner          = "owner"
	TeamMember         = "member"
	TeamAdmin          = "admin"
	TeamLeader         = "leader"
	SpaceOrganization  = "organization"
	SpaceTeam          = "team"
	SpaceIndependent   = "independent"
	TeamLeft           = "left"
	InvitationPending  = "pending"
	InvitationAccepted = "accepted"
	InvitationRejected = "rejected"
	InvitationRevoked  = "revoked"
	InvitationExpired  = "expired"
)

type Team struct {
	ID          string    `json:"id" gorm:"primaryKey;size:36"`
	Name        string    `json:"name" gorm:"size:80;not null"`
	Type        string    `json:"-" gorm:"size:16;not null;default:'independent'"`
	CreatedBy   string    `json:"createdBy" gorm:"size:36;not null;default:''"`
	OwnerUserID string    `json:"ownerUserId" gorm:"size:36;not null;index"`
	ParentID    string    `json:"parentId,omitempty" gorm:"size:36;not null;default:'';index"`
	Status      string    `json:"status" gorm:"size:16;not null"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type TeamMembership struct {
	ID            string     `json:"id" gorm:"primaryKey;size:36"`
	TeamID        string     `json:"teamId" gorm:"size:36;not null;uniqueIndex:idx_team_active_member,where:status = 'active'"`
	UserID        string     `json:"userId" gorm:"size:36;not null;index;uniqueIndex:idx_team_active_member"`
	CanCreateTeam bool       `json:"canCreateTeam" gorm:"not null;default:false"`
	Role          string     `json:"role" gorm:"size:16;not null"`
	Status        string     `json:"status" gorm:"size:16;not null"`
	CreatedAt     time.Time  `json:"joinedAt"`
	EndedAt       *time.Time `json:"endedAt,omitempty"`
}

func (m TeamMembership) ManagesSubteams() bool {
	return m.Role == TeamOwner || m.Role == TeamAdmin
}

func (m TeamMembership) ManagesAssets() bool {
	return m.Role == TeamOwner || m.Role == TeamLeader
}

func (m TeamMembership) CanArchiveAsset(asset Asset) bool {
	return m.ManagesAssets() || (m.UserID != "" && asset.CreatedBy == m.UserID)
}

func (m TeamMembership) ManagesBudget() bool {
	return m.Role == TeamOwner || m.Role == TeamLeader
}

type TeamInviteCode struct {
	ID         string     `json:"id" gorm:"primaryKey;size:36"`
	TeamID     string     `json:"teamId" gorm:"size:36;not null;index:idx_team_codes_active"`
	Digest     string     `json:"-" gorm:"size:64;uniqueIndex:uidx_team_codes_digest;not null"`
	CodeCipher string     `json:"-" gorm:"type:text;not null;default:''"`
	IssuerID   string     `json:"-" gorm:"size:36;not null"`
	ExpiresAt  time.Time  `json:"expiresAt" gorm:"not null;index:idx_team_codes_active"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
	CreatedAt  time.Time  `json:"createdAt"`
}

type TeamInvitation struct {
	ID            string     `json:"id" gorm:"primaryKey;size:36"`
	TeamID        string     `json:"teamId" gorm:"size:36;not null;index;uniqueIndex:idx_team_pending_invite,where:status = 'pending'"`
	InviterUserID string     `json:"inviterUserId" gorm:"size:36;not null"`
	InviteeUserID string     `json:"inviteeUserId" gorm:"size:36;not null;index;uniqueIndex:idx_team_pending_invite"`
	Status        string     `json:"status" gorm:"size:16;not null"`
	ExpiresAt     time.Time  `json:"expiresAt" gorm:"not null"`
	CreatedAt     time.Time  `json:"createdAt"`
	RespondedAt   *time.Time `json:"respondedAt,omitempty"`
}
