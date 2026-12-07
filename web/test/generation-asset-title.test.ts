import { expect, test } from "bun:test";
import { generationAssetTitle } from "@/lib/generation-asset-title";

test("图片和视频优先继承节点名，否则使用输出编号", () => {
    const task = { id: "task-123456", prompt: "  雨夜\n主角穿过街道  " };
    expect(generationAssetTitle({ ...task, clientContext: { assetTitle: "雨夜重逢 · 主镜头" } }, "video", 0, 1)).toBe("雨夜重逢 · 主镜头");
    expect(generationAssetTitle(task, "video", 0, 1)).toBe("视频1");
    expect(generationAssetTitle(task, "image", 1, 3)).toBe("图片2");
    expect(generationAssetTitle({ ...task, clientContext: { batchIndex: 2, batchCount: 3 } }, "image", 0, 1)).toBe("图片3");
    expect(generationAssetTitle({ ...task, prompt: "🌙".repeat(49) }, "audio", 0, 1)).toBe("🌙".repeat(48) + "…");
    expect(generationAssetTitle({ ...task, prompt: "" }, "audio", 0, 1)).toBe("生成音频 · task-123");
});
