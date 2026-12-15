import { expect, test } from "bun:test";
import { zhCN as canvasAZh } from "../src/i18n/messages/areas/canvasA/zh-CN";
import { readFileSync } from "node:fs";

const component = readFileSync(new URL("../src/components/canvas/canvas-workspace-overlays.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/styles/globals.css", import.meta.url), "utf8");

test("connection menu omits the header and keeps option descriptions accessible", () => {
    expect(component).not.toContain("引用当前节点");
    expect(component).not.toContain(">创建下一步</span>");
    expect(component).not.toContain("ChevronRight");
    expect(component).not.toContain("absolute inset-x-8 top-0 h-px");
    const list = component.slice(component.indexOf("const CONNECTION_CREATE_OPTIONS"), component.indexOf("export function CanvasConnectionCreateMenu("));
    const options = list.match(/\{ type: CanvasNodeType\.\w+, title: "[^"]+", description: "[^"]+"/g) || [];
    expect(options).toHaveLength(8);
    expect(list).not.toContain("CanvasNodeType.Config");
    expect(component).toContain("aria-description={disabledReason || description}");
    expect(list).toContain('title: "批量创作表"');
    expect(list).toContain("type: CanvasNodeType.BatchTable");
    expect(component).toContain("onCreate(option.type)");
});

test("add-node submenu displays two-column node rows without a resource group", () => {
    const menu = readFileSync(new URL("../src/components/canvas/canvas-create-menu.tsx", import.meta.url), "utf8");
    const context = readFileSync(new URL("../src/components/canvas/canvas-context-menu.tsx", import.meta.url), "utf8");
    expect(menu).toContain('aria-label={t("canvasA.createMenu.nodesGroup")} className="grid grid-cols-2');
    expect(canvasAZh.createMenu.nodesGroup).toBe("创作节点");
    expect(menu).not.toContain("canvasA.createMenu.footerGroup");
    expect(menu).toContain("[&_button:focus-visible]:outline-solid!");
    expect(context).toContain("aria-expanded={expanded}");
    expect(context).toContain("data-canvas-wheel-scroll");
});

test("connection menu keeps fixed rows and only shows a tooltip for disabled options", () => {
    const option = component.slice(component.indexOf("function ConnectionCreateOption("), component.indexOf("function clamp("));
    expect(option).not.toContain("motion.button");
    expect(option).toContain("flex h-10 w-full");
    expect(option).not.toContain("description}</span>");
    expect(css).not.toContain(".canvas-connection-create-description");
    expect(css).not.toContain(".canvas-connection-create-detail");
    expect(component).not.toContain("canvas-connection-create-detail");
    expect(option).toContain("<AntTooltip title={disabledReason}");
    expect(component).toContain("previous?.x === event.clientX && previous.y === event.clientY");
    expect(component).not.toContain("SpotlightSurface");
    expect(component).toContain("aria-disabled={Boolean(disabledReason)}");
    expect(component).toContain("if (!disabledReason) onClick()");
    expect(component).toContain('event.key === "Escape"');
});
