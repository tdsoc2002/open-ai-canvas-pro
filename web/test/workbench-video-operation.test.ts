import { expect, test } from "bun:test";

import { workbenchVideoImageRole, workbenchVideoInputIssue, workbenchVideoOperation, workbenchVideoRetryIssue } from "../src/pages/workbench/workbench-input";
import { inferVideoOperation } from "../src/lib/model-selection";
import { createModelChannel, defaultConfig } from "../src/stores/use-config-store";

test("工作台普通上传不按张数设置首帧，只有指定的帧槽位分配帧角色", () => {
    const first = { kind: "image", role: workbenchVideoImageRole(undefined, []) };
    const second = { kind: "image", role: workbenchVideoImageRole(undefined, [first]) };
    expect([first.role, second.role]).toEqual(["reference", "reference"]);
    expect(workbenchVideoOperation([first])).toBe("reference_to_video");
    expect(workbenchVideoOperation([first, second])).toBe("reference_to_video");
    expect(workbenchVideoImageRole("首帧图片", [first])).toBe("first_frame");
    expect(workbenchVideoImageRole("尾帧图片", [])).toBe("last_frame");
    expect(workbenchVideoImageRole(undefined, [{ role: "first_frame" }])).toBe("reference");
});

test("腾讯 VOD Seedance 在提交前拒绝关键帧混用，保留普通参考和显式首尾帧", () => {
    const model = "doubao-seedance-2-5-260628";
    const channel = createModelChannel({ id: "vod", scope: "system", models: [model], modelCosts: [{ model, protocol: "tencent-vod-vs", capability: "video", billingMode: "per_second", unitPriceMicrocredits: 1000000 }] });
    const config = { ...defaultConfig, channels: [channel], videoSeconds: "5" };
    const issue = (...references: { kind: string; role?: string }[]) => workbenchVideoInputIssue(config, `vod::${model}`, references, true);
    const first = { kind: "image", role: "first_frame" };
    const last = { kind: "image", role: "last_frame" };
    const ref = { kind: "image", role: "reference" };
    expect(issue(ref)).toBe("");
    expect(issue(ref, ref)).toBe("");
    expect(issue(first)).toBe("");
    expect(issue(first, last)).toBe("");
    expect(issue(first, ref)).toContain("混用");
    expect(issue(first, { kind: "video" })).toContain("混用");
    expect(issue(first, { kind: "audio" })).toContain("混用");
    expect(issue(last)).toContain("首帧");
});

test("保留原图切换模型时提示调整用途，重试使用原始参数检查当前限制", () => {
    const models = ["magi-2", "kling-video-v4.5-preview", "wan3.0-video"];
    const channel = createModelChannel({ id: "vod", scope: "system", interfaceType: "tencent-vod-vs", models });
    const config = { ...defaultConfig, channels: [channel], videoSeconds: "5", size: "16:9" };
    const first = { kind: "image", role: "first_frame", resourceId: "a" } as const;
    const ref = { kind: "image", role: "reference", resourceId: "b" } as const;
    expect(workbenchVideoInputIssue(config, "vod::magi-2", [first], true)).toContain("选用途");
    expect(workbenchVideoInputIssue(config, "vod::kling-video-v4.5-preview", [ref], true)).toContain("选用途");
    const parameters = { seconds: 5, ratio: "16:9", resolution: "1080P" };
    const original = { parameters, references: [ref] };
    expect(workbenchVideoRetryIssue(config, "vod::magi-2", null, original, "生成视频")).toBe("");
    expect(workbenchVideoRetryIssue(config, "vod::wan3.0-video", null, { parameters, references: [first, ref] }, "生成视频")).toContain("混用");
    expect(workbenchVideoRetryIssue(config, "vod::kling-video-v4.5-preview", null, { parameters: { ...parameters, resolution: "720P" }, references: [first] }, "生成视频")).toContain("分辨率");
});

test("video workbench distinguishes frames from reference media", () => {
    const first = { kind: "image", role: "first_frame" };
    const last = { kind: "image", role: "last_frame" };
    const reference = { kind: "image", role: "reference" };
    const video = { kind: "video" };
    const audio = { kind: "audio" };
    for (const [references, operation] of [
        [[], "text_to_video"],
        [[first], "image_to_video"],
        [[last, first], "image_to_video"],
        [[reference], "reference_to_video"],
        [[{ kind: "image" }], "reference_to_video"],
        [[first, reference], "reference_to_video"],
        [[video], "reference_to_video"],
        [[audio], "audio_to_video"],
        [[first, audio], "image_to_video"],
        [[reference, audio], "reference_to_video"],
    ] as const) {
        expect(workbenchVideoOperation(references)).toBe(operation);
    }
});

test("model selection uses explicit image roles while preserving legacy count-based input", () => {
    const input = { textCount: 1, imageCount: 1, videoCount: 0, audioCount: 0, characterCount: 0 };
    expect(inferVideoOperation(input)).toBe("image_to_video");
    expect(inferVideoOperation({ ...input, referenceImageCount: 0 })).toBe("image_to_video");
    expect(inferVideoOperation({ ...input, referenceImageCount: 1 })).toBe("reference_to_video");
});
