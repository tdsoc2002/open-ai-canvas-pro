import type { JSONContent } from "@tiptap/core";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";

/** 文本和 Markdown 共用节点，只有展示格式不同。 */
export function isMarkdownText(node: CanvasNodeData | null | undefined) {
    return node?.metadata?.textFormat === "markdown";
}

export function canvasTextDocument({ richText, content }: Pick<CanvasNodeMetadata, "richText" | "content"> = {}): JSONContent {
    // Markdown 编辑曾写入空对象。只有完整文档才能交给 ProseMirror 解析。
    if (richText?.type === "doc") return richText;
    if (!content) return { type: "doc", content: [{ type: "paragraph" }] };
    return {
        type: "doc",
        content: content.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : undefined })),
    };
}
