import { expect, test } from "bun:test";

test("Agent 对话和设置复用创作页模型选择器，并且只展示文本模型", async () => {
    // 面板拆分为主组件、展示组件与事件归约三个模块，源码约束覆盖整个模块组。
    const panel = (await Promise.all(["canvas-cloud-agent-panel.tsx", "canvas-cloud-agent-panel-parts.tsx", "canvas-cloud-agent-events.ts"].map((file) => Bun.file(new URL(`../src/components/canvas/${file}`, import.meta.url)).text()))).join("\n");
    const settings = await Bun.file(new URL("../src/components/canvas/canvas-cloud-agent-settings.tsx", import.meta.url)).text();
    const css = await Bun.file(new URL("../src/components/canvas/canvas-cloud-agent.css", import.meta.url)).text();
    const pickerCss = await Bun.file(new URL("../src/styles/shared/model-picker.css", import.meta.url)).text();

    expect(panel).toContain('capability="text"');
    expect(panel).toContain('variant="creation"');
    expect(panel).toContain('popoverClassName="agent-model-picker-popover"');
    expect(panel).toContain('selectableModelsByCapability(config, "text")');
    expect(panel).toContain('placeholder="选择文本模型"');

    expect(settings).toContain('capability="text"');
    expect(settings).toContain('variant="creation"');
    expect(settings).toContain('popoverClassName="agent-model-picker-popover"');
    expect(settings).toContain('placeholder="选择文本模型"');

    expect(css).toContain(".agent-model-picker-popover");
    expect(css).toContain("z-index: calc(var(--z-modal-overlay) + 1000)");

    const twoPane = pickerCss.match(/\.canvas-model-picker-two-pane \{[^}]+\}/)?.[0] || "";
    expect(twoPane).toContain("min-height: 0");
    // 双栏继承共享样式的拉伸布局，不能恢复按内容撑高的顶部对齐。
    expect(twoPane).not.toMatch(/align-items:\s*(?:start|flex-start)/);
    expect(twoPane).not.toContain("min-height: 300px");
});

test("仅 Agent 对话使用先选分类再进入的单列模型菜单", async () => {
    const panel = await Bun.file(new URL("../src/components/canvas/canvas-cloud-agent-panel-parts.tsx", import.meta.url)).text();
    const settings = await Bun.file(new URL("../src/components/canvas/canvas-cloud-agent-settings.tsx", import.meta.url)).text();
    const creation = await Bun.file(new URL("../src/pages/create/creation-workspace.tsx", import.meta.url)).text();
    const picker = await Bun.file(new URL("../src/components/model-picker.tsx", import.meta.url)).text();
    expect(panel).toContain('layout="agent-compact"');
    expect(settings).not.toContain('layout="agent-compact"');
    expect(creation).not.toContain('layout="agent-compact"');
    expect(picker).toContain('placement={preferBelow ? "bottomLeft" : "topLeft"}');
    expect(picker).toContain("renderModelOptionList(compactGroup.models, renderModelOption)");
    expect(picker).toContain("返回模型分类");
    expect(picker).toContain("onClick={returnToGroups}");
    expect(picker).not.toContain("canvas-model-picker-compact-channels");
});
