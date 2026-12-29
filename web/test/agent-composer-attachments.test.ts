import { expect, test } from "bun:test";
import { checkAgentAttachmentFiles } from "@/lib/canvas/agent-composer-attachments";

test("Agent 图片附件在单文件限制为 0 时放行大图，启用后须严格小于上限", () => {
    const image = new File([], "large.png", { type: "image/png" });
    Object.defineProperty(image, "size", { value: 51 * 1024 * 1024 });
    const options = { existingCount: 0, existingKeys: new Set<string>() };
    expect(checkAgentAttachmentFiles([image], { ...options, maxBytes: 0 }).accepted).toEqual([image]);
    expect(checkAgentAttachmentFiles([image], { ...options, maxBytes: image.size }).accepted).toHaveLength(0);
    expect(checkAgentAttachmentFiles([image], { ...options, maxBytes: image.size + 1 }).accepted).toEqual([image]);
});
