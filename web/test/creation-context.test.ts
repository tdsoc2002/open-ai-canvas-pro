import { expect, test } from "bun:test";
import { creationContextRequest, creationHistoryIndex, creationTextHistory, parseCreationContext } from "../src/pages/create/creation-context";
import { buildCreationMentionReferences, expandCreationPrompt, selectedCreationReferences, removeCreationReferenceTokens } from "../src/pages/create/creation-references";
import type { CreationMessage } from "../src/pages/create/creation-types";
import { historyMessagePayload } from "../src/services/creation-history-payload";

const messages: CreationMessage[] = [
    { id: "request", role: "user", createdAt: "", mode: "image", content: "粉色头发的角色" },
    { id: "images", role: "assistant", createdAt: "", mode: "image", content: "已生成", status: "done", resultNumber: 9, resultStorageKeys: ["resource:a", "resource:b"], pinnedResults: [1] },
    { id: "text", role: "assistant", createdAt: "", mode: "text", content: "换成蓝色头发", status: "done" },
    { id: "video", role: "assistant", createdAt: "", mode: "video", content: "已生成", status: "done", resultStorageKeys: ["resource:v"] },
    { id: "failed", role: "assistant", createdAt: "", mode: "image", content: "生成失败", status: "error" },
];

test("历史作品按批次编号，显示顺序变化不会改变已保存的引用", () => {
    const index = creationHistoryIndex(messages, []);
    const images = index.byMessage.get("images")!;
    expect(images.map((entry) => entry.reference.label)).toEqual(["历史图片9", "历史图片10"]);
    expect(images[1].pinned).toBe(true);
    expect(images[1].attachment?.storageKey).toBe("resource:b");
    expect(index.byMessage.has("failed")).toBe(false);
    expect(creationHistoryIndex(messages.slice(1), []).byMessage.get("images")![1].reference.mentionToken).toBe(images[1].reference.mentionToken);
    expect(historyMessagePayload(messages[1])).toMatchObject({ resultNumber: 9, pinnedResults: [1] });
    expect(creationTextHistory(messages).map((item) => item.content)).toEqual(["粉色头发的角色", "换成蓝色头发"]);
});

test("不同媒体的编号分别映射，历史文字按原文展开，不能误选前缀相同的编号", () => {
    const index = creationHistoryIndex(messages, []);
    const attachments = [index.byMessage.get("video")![0].attachment!, index.byMessage.get("images")![1].attachment!];
    const refs = [...buildCreationMentionReferences([], attachments), index.byMessage.get("text")![0].reference];
    const prompt = refs.map((ref) => ref.mentionToken).join(" ");
    const expanded = expandCreationPrompt(prompt, selectedCreationReferences(prompt, refs), attachments);
    expect(expanded).toContain("@历史视频1：参考视频 1");
    expect(expanded).toContain("@历史图片10：参考图片 1");
    expect(expanded).toContain("换成蓝色头发");
    expect(expandCreationPrompt("继续修改", [], attachments)).toContain("@历史图片10：参考图片 1");
    const one = { ...refs[1], label: "历史图片1" };
    expect(selectedCreationReferences("@历史图片10", [one, refs[1]])).toEqual([refs[1]]);
    expect(removeCreationReferenceTokens("@历史图片10", [one])).toBe("@历史图片10");
});

test("自动上下文不提交地址或素材键，只允许选取窗口内且模型支持的作品", () => {
    const index = creationHistoryIndex(messages, []);
    const request = creationContextRequest(messages, index.byMessage, "image", "只改头发", { maxImages: 1, maxVideos: 0 });
    expect(request.instruction).not.toContain("resource:");
    expect(request.instruction).not.toContain("/api/resources/");
    expect(parseCreationContext('{"note":"沿用角色","references":["历史图片10"]}', request).ids).toEqual(["history:images:1"]);
    expect(parseCreationContext('{"note":"","references":[]}', request)).toEqual({ note: "", ids: [] });
    for (const items of [["历史视频1"], ["历史图片99"], ["历史图片9", "历史图片10"], ["https://example.org/"]]) {
        expect(() => parseCreationContext(JSON.stringify({ note: "", references: items }), request)).toThrow();
    }
    expect(() => parseCreationContext("无效输出", request)).toThrow();
    const older = creationContextRequest([...messages, ...Array(12).fill(messages[2])], index.byMessage, "image", "继续", { maxImages: 1, maxVideos: 0 });
    expect(older.candidates).toHaveLength(0);
});
