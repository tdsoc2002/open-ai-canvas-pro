import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getWorkspaceAntThemeConfig } from "../src/lib/app-theme";
describe("asset library header buttons", () => {
    test("user pages share control geometry without a light-only outline override", () => {
        const css = readFileSync(resolve(import.meta.dir, "../src/styles/globals.css"), "utf8");
        const theme = getWorkspaceAntThemeConfig();
        // 按钮与输入控件使用同一套工作台尺寸。
        expect(theme.token?.controlHeight).toBe(32);
        expect(theme.token?.controlHeightSM).toBe(28);
        expect(theme.components?.Button?.borderRadius).toBe(theme.token?.borderRadius);
        expect(theme.components?.Input?.borderRadius).toBe(theme.token?.borderRadius);
        expect(theme.components?.Select?.borderRadius).toBe(theme.token?.borderRadius);
        expect(css).toContain("--user-control-height: 32px;");
        expect(css).toContain("--user-radius-button: 8px;");
        // 次要按钮是带 1px 边缘的实体键，明暗主题共用 button-tokens.css 的同一组组件变量，而不是亮色专用覆盖。
        expect(theme.components?.Button?.defaultBg).toBe("var(--button-secondary-bg)");
        expect(theme.components?.Button?.defaultBorderColor).toBe("var(--button-secondary-border)");
        expect(theme.components?.Button?.textTextColor).toBe("var(--button-ghost-fg)");
        expect(css).not.toContain("html:not(.dark) .library-page .app-page-header .ant-btn");
        expect(css).not.toContain("html .assets-library-page .app-page-header .assets-header-action-buttons .ant-btn");
    });
});
