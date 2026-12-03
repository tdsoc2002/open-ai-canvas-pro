import { afterEach, describe, expect, test } from "bun:test";
import { canvasAppearanceForPreset, resolveCanvasAppearance, resolveCanvasGridColor, switchCanvasAppearanceTheme, updateCustomCanvasAppearance } from "../src/lib/canvas/canvas-appearance";
import { useThemeStore } from "../src/stores/use-theme-store";

const workspaceBefore = useThemeStore.getState().theme;
afterEach(() => {
    useThemeStore.setState({ theme: workspaceBefore });
});

describe("canvas follows the global theme", () => {
    test("default workspace aliases share the white semantic background", async () => {
        const css = await Bun.file(new URL("../src/styles/globals.css", import.meta.url)).text();
        expect(css.match(/--background:\s*(#[a-f0-9]+);/i)?.[1].toUpperCase()).toBe("#FFFFFF");
        expect(css).toContain("--user-page-bg: var(--background)");
        expect(css).not.toContain("--workspace-canvas: #f4f4f5");
        expect(css).toContain("--background: #0f0f11");
        expect(css).toContain("--user-page-bg: #151517");
    });

    test("uses the global tone's saved colors without changing the stored appearance", () => {
        const dark = updateCustomCanvasAppearance(canvasAppearanceForPreset("slate"), { backgroundColor: "#242628", gridColor: "#FFFFFF", gridOpacity: 20 }, "dark");
        const saved = canvasAppearanceForPreset("pink", dark);
        const original = JSON.stringify(saved);
        const { setTheme } = useThemeStore.getState();

        setTheme("dark");
        const darkTheme = useThemeStore.getState().theme;
        const displayed = switchCanvasAppearanceTheme(saved, darkTheme);
        expect(resolveCanvasAppearance(displayed, darkTheme)).toMatchObject({ baseTheme: "dark", background: "#242628" });
        expect(resolveCanvasGridColor(displayed, darkTheme, "dots")).toBe("rgba(255,255,255,0.2)");

        setTheme("light");
        expect(switchCanvasAppearanceTheme(saved, useThemeStore.getState().theme)).toBe(saved);
        expect(JSON.stringify(saved)).toBe(original);
    });
});
