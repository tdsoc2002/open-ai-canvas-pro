package handler

import (
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// Reject skill requests before parsing uploads or fetching remote packages.
func requireSkillAdministration(svc *service.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		if err == nil {
			err = svc.RequireSkillAdministrator(actor.ID)
		}
		if err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		c.Header("Cache-Control", "private, no-store")
		c.Next()
	}
}

const skillOwnerKey = "workspaceSkillOwner"

func requireSkillAccess(svc *service.Service) gin.HandlerFunc {
	return func(c *gin.Context) {
		actor, err := currentUser(c, svc)
		var owner string
		if err == nil {
			owner, err = svc.CloudAgentWorkspaceKey(actor.ID, c.Param("teamId"))
		}
		if err == nil {
			err = svc.RequireSkillAccess(owner)
		}
		if err != nil {
			failService(c, err)
			c.Abort()
			return
		}
		c.Set(skillOwnerKey, owner)
		c.Header("Cache-Control", "private, no-store")
		c.Next()
	}
}
