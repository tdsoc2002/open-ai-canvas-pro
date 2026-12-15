package app

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base32"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
)

type TeamCodeView struct {
	TeamID     string    `json:"teamId"`
	Name       string    `json:"name"`
	ParentName string    `json:"parentName,omitempty"`
	ExpiresAt  time.Time `json:"expiresAt"`
}

type TeamInviteLink struct {
	ID         string     `json:"id"`
	TeamID     string     `json:"teamId"`
	Code       string     `json:"code,omitempty"`
	Unreadable bool       `json:"unreadable,omitempty"`
	ExpiresAt  time.Time  `json:"expiresAt"`
	Expired    bool       `json:"expired"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
}

func codeDigest(code string) string {
	sum := sha256.Sum256([]byte(strings.ToUpper(strings.TrimSpace(code))))
	return hex.EncodeToString(sum[:])
}

type TeamInviteLinkPage struct {
	Links    []TeamInviteLink `json:"links"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
}

func (s *Service) ListTeamCodes(actor, id string, page, pageSize int) (*TeamInviteLinkPage, error) {
	if _, err := s.requireTeamMember(actor, id, teamPeople); err != nil {
		return nil, err
	}
	issuers, err := s.repo.TeamCodeIssuers(id)
	if err != nil {
		return nil, err
	}
	// 先过滤无权签发的人员，保证总数和每页记录使用相同的可见范围。
	allowed := []string{actor}
	for _, issuer := range issuers {
		if issuer == actor {
			continue
		}
		if _, err := s.requireTeamMember(issuer, id, teamPeople); err != nil {
			var denied *AppError
			if errors.As(err, &denied) && denied.Status == 403 {
				continue
			}
			return nil, err
		}
		allowed = append(allowed, issuer)
	}
	now := time.Now()
	rows, total, err := s.repo.ListTeamCodes(id, allowed, now, page, pageSize)
	if err != nil {
		return nil, err
	}
	links := make([]TeamInviteLink, 0, len(rows))
	for _, row := range rows {
		link := TeamInviteLink{ID: row.ID, TeamID: row.TeamID, ExpiresAt: row.ExpiresAt, Expired: !row.ExpiresAt.After(now), RevokedAt: row.RevokedAt}
		if row.CodeCipher != "" {
			code, err := s.decryptSettingSecret(row.CodeCipher)
			if err != nil || codeDigest(code) != row.Digest {
				link.Unreadable = true
			} else {
				link.Code = code
			}
		}
		links = append(links, link)
	}
	return &TeamInviteLinkPage{Links: links, Total: total, Page: page, PageSize: pageSize}, nil
}

func (s *Service) IssueTeamCode(actor, id string, days int) (*TeamInviteLink, error) {
	if days < 1 || days > 30 {
		return nil, BadAuthRequest("有效期须为 1 至 30 天")
	}
	var random [10]byte
	rand.Read(random[:])
	code := base32.StdEncoding.EncodeToString(random[:])
	ciphertext, err := s.encryptSettingSecret(code)
	if err != nil {
		return nil, err
	}
	row := model.TeamInviteCode{
		ID: newID(), TeamID: id, IssuerID: actor, Digest: codeDigest(code), CodeCipher: ciphertext,
		ExpiresAt: time.Now().Add(time.Duration(days) * 24 * time.Hour),
	}
	err = s.withTeamWrite(actor, id, teamPeople, func(tx *repository.Repository, _ *model.TeamMembership) error {
		return tx.CreateTeamCode(&row)
	})
	if err != nil {
		return nil, err
	}
	return &TeamInviteLink{ID: row.ID, Code: code, TeamID: id, ExpiresAt: row.ExpiresAt}, nil
}

func (s *Service) RevokeTeamCode(actor, id, linkID string) error {
	return s.withTeamWrite(actor, id, teamPeople, func(tx *repository.Repository, _ *model.TeamMembership) error {
		err := tx.RevokeTeamCode(id, linkID)
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return teamError(404, "team_code_invalid", "邀请链接不存在、已过期或已停用")
		}
		return err
	})
}

func checkTeamJoin(tx *repository.Repository, team *model.Team, userID string) error {
	if team.Status != model.TeamActive {
		return Forbidden("空间已停用")
	}
	eligible, err := tx.TeamInviteeEligible(team.ID, userID)
	if err != nil {
		return err
	}
	if !eligible {
		return teamError(403, "team_invitee_ineligible", "请先加入所属公司，并确认账号有效")
	}
	if _, err = tx.TeamMembershipForUser(team.ID, userID); err == nil {
		return teamError(409, "team_already_member", "你已经加入该空间")
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	return nil
}

func joinTeam(tx *repository.Repository, teamID, userID string) error {
	member := model.TeamMembership{ID: newID(), TeamID: teamID, UserID: userID, Role: model.TeamMember, Status: model.TeamActive}
	if err := tx.AddTeamMembership(&member); err != nil {
		return err
	}
	return tx.OpenTeamWallets(teamID, member.ID, false)
}

func (s *Service) UseTeamCode(userID, code string, join bool) (*TeamCodeView, error) {
	if len(strings.TrimSpace(code)) != 16 {
		return nil, BadAuthRequest("请输入 16 位邀请码")
	}
	digest := codeDigest(code)
	var view TeamCodeView
	err := s.repo.Transaction(func(tx *repository.Repository) error {
		row, err := tx.FindTeamCode(digest)
		if err != nil {
			return err
		}
		team, err := tx.LockTeam(row.TeamID)
		if err != nil {
			return err
		}
		// 等待空间锁期间，该邀请可能被停用或到期。
		row, err = tx.FindTeamCode(digest)
		if err != nil {
			return err
		}
		if _, err = teamMemberAccess(tx, row.IssuerID, team.ID, teamPeople); err != nil {
			return err
		}
		if err = checkTeamJoin(tx, team, userID); err != nil {
			return err
		}
		view = TeamCodeView{TeamID: team.ID, Name: team.Name, ExpiresAt: row.ExpiresAt}
		if team.ParentID != "" {
			parent, err := tx.ActiveTeam(team.ParentID)
			if err != nil {
				return err
			}
			view.ParentName = parent.Name
		}
		if !join {
			return nil
		}
		if err = joinTeam(tx, team.ID, userID); err != nil {
			return err
		}
		return tx.AcceptPendingTeamInvites(team.ID, userID, time.Now())
	})
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, teamError(404, "team_code_invalid", "邀请码无效或已过期")
	}
	return &view, err
}
