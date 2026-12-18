import { describe, expect, test } from "bun:test";
import { CONTENT_MODERATION_MESSAGE, generationErrorMessage, generationErrorPresentation, generationFailureMetadata, unchangedModeratedPrompt } from "../src/lib/generation-error";
import { STORAGE_LIMIT_REASONS } from "../src/lib/workspace-storage";

test("Agent history quota explains recovery without offering file storage", () => {
    const reason = "agent_history_capacity_exceeded";
    expect(generationErrorMessage({ reason })).toContain("管理员");
    expect(generationErrorMessage({ reason })).not.toMatch(/充值|购买|素材/);
    expect(STORAGE_LIMIT_REASONS.has(reason)).toBe(false);
    expect(STORAGE_LIMIT_REASONS.has("storage_capacity_exceeded")).toBe(true);
});

describe("safe upstream error details", () => {
    test("preserves the exact prompt hint without attributing a word or a refund", () => {
        const raw = '声明式协议任务失败（任务 task_abc123）：task failed with status: FAIL, message: {"name":"DataInspectionFailed","message":"Green net check rejected text (input)"}';
        const metadata = generationFailureMetadata(raw, "original");
        expect(generationErrorPresentation(generationErrorMessage(metadata.errorDetails))).toEqual({
            title: "提示词未通过内容审核",
            description: "请检查是否有错别字或容易引起误解的用词，修改后重新生成。",
        });
        expect(unchangedModeratedPrompt(metadata, "original")).toBe(true);
        expect(unchangedModeratedPrompt(metadata, "edited")).toBe(false);
        expect(unchangedModeratedPrompt(generationFailureMetadata("参考图片未通过内容审核。请检查并更换参考图片后重新生成。", "original"), "original")).toBe(false);
    });
    const detail = "非常抱歉，生成的图片可能违反了关于裸露、色情或情色内容的防护限制。请重试或修改提示语。";
    test("drops upstream detail from the card", () => {
        const message = `模型服务拒绝了请求，请检查模型和参数；上游：${detail}`;
        expect(generationErrorMessage(new Error(message))).toBe("模型服务拒绝了请求，请检查模型和参数");
    });
    test("does not replace a safe upstream message with a generic HTTP hint", () => {
        const message = `模型服务暂时不可用（HTTP 500）；上游：${detail}`;
        expect(generationErrorMessage(message)).toBe("模型服务暂时不可用，请稍后再试。");
        expect(generationErrorMessage("模型服务暂时不可用（HTTP 500）")).toBe("模型服务暂时不可用，请稍后再试。");
    });
    test("keeps details when moderation metadata is stored", () => {
        const message = `内容审核未通过；上游：${detail}`;
        const metadata = generationFailureMetadata(message, "test prompt");
        expect(metadata.errorDetails).toBe(CONTENT_MODERATION_MESSAGE);
        expect(metadata.generationErrorCode).toBe("sensitive_words_detected");
    });
    test("gives actionable hints for known upstream failures", () => {
        expect(generationErrorMessage(`模型服务暂时不可用（HTTP 503）；上游：model_not_found request id abc`)).toContain("更换模型");
        expect(generationErrorMessage(`模型服务拒绝请求；上游：image file too large 25MB`)).toContain("压缩图片");
    });
    test("upstream marker does not bypass URL hiding", () => {
        expect(generationErrorMessage("模型服务请求失败；上游：https://private.test")).toBe("模型服务请求失败");
    });
    test("explains copyright rejection for the input image or output video", () => {
        expect(generationErrorMessage("腾讯 VOD 参考素材登记未通过（The request failed because the input image may be related to copyright.）")).toBe("版权审核未通过。参考图片可能涉及版权，请更换有权使用的图片后再试。");
        expect(generationErrorMessage("声明式协议任务失败（任务 task_abc123）：The request failed because the output video may be related to copyright.")).toBe("版权审核未通过。生成的视频可能涉及版权，请调整提示词或更换参考素材后再试。");
    });
});
