package generation_test

import (
	"os"
	"path/filepath"
	"testing"

	"yingce/backend/internal/generation"
)

func TestOfficialFallbackRegistryIsolatesPluginDirectories(t *testing.T) {
	const provider = "tack2ai-seedance-25-td"
	const name = provider + ".yingce-plugin"
	empty, installed, invalid := t.TempDir(), t.TempDir(), t.TempDir()
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "plugin-packages", name))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(installed, name), data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(invalid, name), []byte("invalid"), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", empty)
	if _, ok := generation.LoadOfficialFallbackRegistry().Resolve(provider); ok {
		t.Fatal("empty plugin directory inherited an adapter")
	}
	t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", installed)
	registry := generation.LoadOfficialFallbackRegistry()
	if _, ok := registry.Resolve(provider); !ok {
		t.Error("installed plugin was hidden by the previous empty directory")
	}
	if generation.LoadOfficialFallbackRegistry() != registry {
		t.Error("unchanged plugin directory missed the cache")
	}
	for _, dir := range []string{invalid, filepath.Join(invalid, "missing"), empty} {
		t.Setenv("CANVAS_OFFICIAL_PLUGIN_DIR", dir)
		if _, ok := generation.LoadOfficialFallbackRegistry().Resolve(provider); ok {
			t.Errorf("unexpected adapter after switching to %s", dir)
		}
	}
}
