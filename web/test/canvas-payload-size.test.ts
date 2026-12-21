import { expect, test } from "bun:test";
import { assertCanvasPayloadFits, CANVAS_PAYLOAD_LIMIT } from "@/lib/canvas/canvas-payload-size";
import { canvasNodeToAsset } from "@/lib/canvas/canvas-node-asset";

test("正文按 UTF-8 与 Go JSON 转义后计入画布限额", () => {
    expect(() => assertCanvasPayloadFits({ content: "a".repeat(3 << 20) })).not.toThrow();
    for (const content of ["x".repeat(CANVAS_PAYLOAD_LIMIT), "字".repeat(2 << 20), "&".repeat(1 << 20), "\n".repeat(2 << 20)]) {
        expect(() => assertCanvasPayloadFits({ content })).toThrow("4 MiB");
    }
});

test("上传文本素材逐字保留正文，不为原件复制一份同内容提示词", () => {
    const content = "  中文🙂\n\n";
    const asset = canvasNodeToAsset({ id: "txt", title: "原文", type: "text", width: 320, height: 160, position: { x: 0, y: 0 }, metadata: { content, storageKey: "resource:txt", prompt: content } }, { canvasId: "demo", source: "canvas-upload" });
    expect(asset?.data).toEqual({ content });
    expect(asset?.metadata?.prompt).toBeUndefined();
});
