import { readFileSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CanvasNodeContent } from "@/components/canvas/canvas-node-content";
import { canvasThemes } from "@/lib/canvas-theme";
import { CanvasNodeType } from "@/types/canvas";

const source = readFileSync(new URL("../src/components/canvas/canvas-node-content.tsx", import.meta.url), "utf8");
const textContent = source.slice(source.indexOf("function TextContent("), source.indexOf("function ", source.indexOf("function TextContent(") + 1));

describe("text node selection (#429)", () => {
    test("多行预览按整行延迟排版，分块后保留所有换行和最后一段正文", () => {
        const content = "中文🙂\r\n\n".repeat(2048) + "最后一行";
        const markup = renderToStaticMarkup(
            createElement(CanvasNodeContent, {
                node: { id: "multi", type: CanvasNodeType.Text, title: "文档", position: { x: 0, y: 0 }, width: 380, height: 280, metadata: { content } },
                theme: canvasThemes.light,
                isEditingContent: false,
                textareaRef: { current: null },
                isBatchRoot: false,
                batchCount: 1,
                batchExpanded: false,
                batchOpening: false,
                batchRecovering: false,
                onContentChange() {},
                onStopEditing() {},
                mentionReferences: [],
            }),
        );
        expect(markup.match(/content-visibility:auto/g)?.length).toBeGreaterThan(1);
        expect(markup.replace(/<[^>]+>/g, "")).toBe(content);
    });

    test("opens the text generation panel on a node click", () => {
        const project = readFileSync(new URL("../src/pages/canvas/project.tsx", import.meta.url), "utf8");
        const clickHandler = project.slice(project.indexOf("const handleSelectedNodeClick ="), project.indexOf("const handleNodeBringToFront ="));
        expect(clickHandler).toMatch(/node.type === CanvasNodeType.Text \|\| node.type === CanvasNodeType.Script\)\s*\{\s*setDialogNodeId\(node.id\)/);
    });

    test("allows plain and rich text previews to reach node selection", () => {
        const preview = textContent.split(") : richTextHTML ? (")[1];
        expect(preview).toBeDefined();
        expect(preview).not.toContain("onMouseDown");
        expect(preview).not.toContain("onPointerDown");
        expect(preview?.match(/onWheel=/g)).toHaveLength(2);
    });

    test("keeps editing gestures isolated from canvas dragging", () => {
        const editor = textContent.split(") : richTextHTML ? (")[0];
        expect(editor).toContain("onMouseDown={(event) => event.stopPropagation()}");
        expect(editor).toContain("onPointerDown={(event) => event.stopPropagation()}");
    });
});
