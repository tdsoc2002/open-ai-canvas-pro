import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

describe("乐见真实画布编辑器组件合同", () => {
    test("乐见皮肤合并底部视图和编辑工具，其他皮肤及专注模式保留原布局", () => {
        const page = source("pages/canvas/project.tsx");
        expect(page).toContain('useThemePack()?.workspaceStyle === "joysee"');
        expect(page).toContain("const combineCanvasTools = joyseeEditor && !focusMode");
        expect(page).toContain("viewControls={combineCanvasTools ? canvasViewControls : undefined}");
        expect(page).toContain("const leftCanvasTools = joyseeEditor && showWorkspace");
        expect(page).toContain("railToolsRef={leftCanvasTools ? setRailToolsHost : undefined}");
        expect(page).toContain("viewSwitch={leftCanvasTools ? undefined : viewSwitch}");
        expect(page).toContain("viewSwitch={leftCanvasTools ? viewSwitch : undefined}");
        expect(page).toContain("!isAssetView && !focusMode && !combineCanvasTools ? (");
        expect(page).toContain("onFollowAgentChange={dramaCanvas ? undefined : setAgentFollowCamera}");
        expect(page).not.toContain("CanvasAgentHud");
        expect(page).toContain("vertical={joyseeEditor && focusMode}");
        for (const callback of ["onScaleChange={setZoomScale}", "onFitContent={fitCanvasContent}", "onHideNodeConnectionsChange={setHideNodeConnections}"]) expect(page).toContain(callback);
        const toolbar = source("components/canvas/canvas-toolbar.tsx");
        expect(toolbar).toMatch(/joysee-canvas-dock pointer-events-auto[\s\S]+?<FloatingDock ref=\{dockRef\} items=\{dockItems\}[\s\S]+?joysee-canvas-dock-divider[\s\S]+?\{viewSwitch\}\s*\{viewControls\}/);
        expect(toolbar).toContain("getPanelX(rootRef.current, panelAnchor.current, width)");
    });

    test("精简顶栏不删除导入、搜索、专注及重命名入口", () => {
        const bar = source("pages/canvas/canvas-project-top-bar.tsx");
        for (const callback of ["onImportLibTV", "onImportTapNow", "onEnterFocusMode", "onOpenSearch", "onStartTitleEditing"]) expect(bar).toContain(callback);
    });

    test("工作台与画布的账户菜单切换同一个全局主题", () => {
        expect(source("pages/canvas/canvas-project-top-bar.tsx")).toContain("<WorkspaceAccountMenu />");
        expect(source("components/layout/workspace-top-bar.tsx")).toContain("<WorkspaceAccountMenu />");
        const page = source("pages/canvas/project.tsx");
        expect(page).toContain("switchCanvasAppearanceTheme(canvasAppearance, colorTheme)");
        expect(page).toContain("appearance={displayedAppearance}");
        const share = source("pages/canvas/shared.tsx");
        expect(share).toContain("switchCanvasAppearanceTheme(loadedAppearance.appearance, colorTheme)");
        const menu = source("components/layout/workspace-account-menu.tsx");
        expect(menu).toContain("useThemeStore((state) => state.setTheme)");
        expect(menu).toContain('<label className="workspace-account-menu-row">');
    });

    test("入口登记主题后重新套用已解析外观，专用样式不影响其他主题", () => {
        const entry = source("application.tsx");
        expect(entry.indexOf('import "@/themes/load"')).toBeLessThan(entry.indexOf("applyThemePackCanvas(useAppearanceStore.getState().appearance.skinId)"));
        expect(entry.indexOf("applyThemePackCanvas(useAppearanceStore.getState().appearance.skinId)")).toBeLessThan(entry.indexOf("createRoot(document"));
        const css = source("themes/joysee-minimal/canvas-editor.css");
        expect(css).toContain(':root[data-skin="joysee-minimal"] .joysee-canvas-editor');
        expect(css).toContain(".joysee-canvas-dock-divider");
    });
});
