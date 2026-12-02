package handler

import (
	"testing"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

func TestPersonalConfigurationRoutesAreRemoved(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	group := router.Group("/api")
	RegisterCanvasAPI(group, &service.Service{})
	retired := map[string]bool{
		"/api/settings/oss":             true,
		"/api/settings/oss/test":        true,
		"/api/runninghub/workflow-info": true,
		"/api/runninghub/app-info":      true,
		"/api/ai/models":                true,
		"/api/ai/custom":                true,
	}
	foundPlatformTest := false
	for _, route := range router.Routes() {
		if retired[route.Path] {
			t.Errorf("retired route %s %s is still registered", route.Method, route.Path)
		}
		if route.Method == "POST" && route.Path == "/api/admin/settings/oss/test" {
			foundPlatformTest = true
		}
	}
	if !foundPlatformTest {
		t.Fatal("platform storage connection test is not registered")
	}
	for route := range retired {
		if _, _, ok := shortSystemProxyPath(route); ok {
			t.Errorf("retired route %s can fall through to the system proxy", route)
		}
	}
}
