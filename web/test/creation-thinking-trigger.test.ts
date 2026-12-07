import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("home thinking is directly draggable without opening a menu", () => {
    const source = readFileSync(new URL("../src/pages/create/creation-workspace.tsx", import.meta.url), "utf8");
    const control = source.slice(source.indexOf("function ThinkingControl("), source.indexOf("function DurationMenu("));
    expect(control).toContain("<ThinkingLevelSlider");
    expect(control).toContain("onChange={onChange}");
    expect(control).not.toContain("<Popover");
    expect(control).not.toContain("<button");
});

test("Agent chat exposes a slider only for adjustable strength and keeps the declared control in settings", () => {
    const parts = readFileSync(new URL("../src/components/canvas/canvas-cloud-agent-panel-parts.tsx", import.meta.url), "utf8");
    const composer = parts.slice(parts.indexOf("export function ComposerModelPicker("), parts.indexOf("export function ComposerTopSkillActions("));
    expect(composer).toContain("<ThinkingLevelSlider");
    expect(composer).toContain("hasAdjustableThinkingStrength(thinking)");
    expect(composer).toContain("onChange={onReasoningModeChange}");
    expect(composer).toContain('className="agent-model-thinking-inline"');
    const settings = readFileSync(new URL("../src/components/canvas/canvas-cloud-agent-settings.tsx", import.meta.url), "utf8");
    expect(settings).toContain("hasAdjustableThinkingStrength(thinking)");
    expect(settings).toContain("<SegmentedControl<AgentReasoningMode>");
    const panel = readFileSync(new URL("../src/components/canvas/canvas-cloud-agent-panel.tsx", import.meta.url), "utf8");
    const wiring = panel.slice(panel.indexOf("<ComposerModelPicker"));
    expect(wiring).toContain("thinking={thinking}");
    expect(wiring).toContain("reasoningMode={reasoningMode}");
    expect(wiring).toContain("onReasoningModeChange={setReasoningMode}");
});
