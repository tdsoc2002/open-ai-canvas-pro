import { systemModelQuoteRequest } from "@/lib/model-pricing";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { preserveVideoSettings } from "@/lib/media-settings";
import { modelCompatibilityError } from "@/lib/model-selection";
import { videoResolutionComparisonKey } from "@/lib/video-generation-options";
import { videoImageRoleIssue } from "@/lib/video-image-roles";
import type { WorkbenchReferenceSlot, WorkbenchTool } from "@/services/api/workbench";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { WorkbenchTaskReferenceSnapshot } from "./workbench-batches";

export function workbenchVideoImageRole(slotName: string | undefined, existing: ReadonlyArray<{ role: string }>) {
    if (slotName?.includes("首帧") && !existing.some((item) => item.role === "first_frame")) return "first_frame";
    if (slotName?.includes("尾帧") && !existing.some((item) => item.role === "last_frame")) return "last_frame";
    return "reference";
}

export function workbenchVideoOperation(references: ReadonlyArray<{ kind: string; role?: string }>) {
    if (references.some((reference) => reference.kind === "video" || (reference.kind === "image" && reference.role !== "first_frame" && reference.role !== "last_frame"))) return "reference_to_video";
    if (references.some((reference) => reference.kind === "image")) return "image_to_video";
    if (references.some((reference) => reference.kind === "audio")) return "audio_to_video";
    return "text_to_video";
}

export function workbenchVideoInputIssue(config: AiConfig, model: string, references: ReadonlyArray<{ kind: string; role?: string; slotKey?: string }>, hasPrompt: boolean, tool?: WorkbenchTool | null) {
    const slots = tool?.inputContract?.slots ?? [];
    if (slots.length && references.some((item) => !slots.some((slot) => slot.key === item.slotKey && slot.mediaTypes.some((kind) => kind === item.kind)))) {
        return "素材位置或类型与当前场景不匹配，请重新选择素材。";
    }
    for (const slot of slots) {
        if (references.filter((item) => item.slotKey === slot.key).length > slot.maxCount) return `“${slot.name}”最多允许 ${slot.maxCount} 个素材，请移除多余素材。`;
    }
    const images = references.filter((reference) => reference.kind === "image");
    const profile = modelCapabilityConfigFor(config, model).video;
    if (!profile) return "当前模型不支持视频生成";
    const roleIssue = videoImageRoleIssue(profile, images);
    if (roleIssue) return roleIssue;
    const videoImageRoles = images.map(({ role }) => (!role || role === "reference" ? "reference_image" : role));
    return modelCompatibilityError(config, model, {
        capability: "video",
        videoOperation: workbenchVideoOperation(references),
        videoSeconds: config.videoSeconds,
        options: { size: config.size },
        input: {
            textCount: Number(hasPrompt),
            imageCount: images.length,
            referenceImageCount: videoImageRoles.filter((role) => role === "reference_image").length,
            videoImageRoles,
            videoCount: references.filter((reference) => reference.kind === "video").length,
            audioCount: references.filter((reference) => reference.kind === "audio").length,
            characterCount: 0,
        },
    });
}

type VideoRetryInput = {
    parameters: Record<string, unknown>;
    references: Array<Omit<WorkbenchTaskReferenceSnapshot, "resourceId"> & { resourceId?: string }>;
};

export function workbenchVideoRetryIssue(config: AiConfig, model: string, tool: WorkbenchTool | null, snapshot: VideoRetryInput, prompt: string) {
    if (snapshot.references.some((reference) => !reference.resourceId)) return "原任务缺少素材，请重新选择。";
    const missing = missingWorkbenchInput(tool, snapshot.references);
    if (missing) return `请补齐“${missing.name}”。`;
    const hasPrompt = Boolean(prompt.trim());
    if (workbenchPromptRequired(tool) && !hasPrompt) return "请填写画面描述。";
    const profile = modelCapabilityConfigFor(config, model).video;
    if (!profile) return "当前模型不支持视频生成";
    if (profile.references.promptMaxChars && prompt.length > profile.references.promptMaxChars) return "描述超过当前模型支持的长度。";
    const seconds = String(snapshot.parameters.seconds ?? "");
    const ratio = String(snapshot.parameters.ratio ?? "");
    const resolution = String(snapshot.parameters.resolution ?? "");
    // 重试会原样发送已保存的请求，不能把不兼容的原参数按当前默认值校验通过。
    const adapted = preserveVideoSettings(profile, { seconds, ratio, resolution }, resolveModelRequestConfig(config, model).interfaceType);
    if (ratio && adapted.ratio !== ratio) return "当前模型不支持原画幅。";
    if (resolution && videoResolutionComparisonKey(adapted.resolution) !== videoResolutionComparisonKey(resolution)) return "当前模型不支持原分辨率。";
    return workbenchVideoInputIssue({ ...config, model, videoModel: model, videoSeconds: seconds, size: ratio, vquality: resolution }, model, snapshot.references, hasPrompt, tool);
}

export function workbenchPromptRequired(tool: WorkbenchTool | null) {
    return !tool || tool.inputContract?.promptRequired !== false || (tool.inputContract?.minTextReferences || 0) > 0;
}

export function missingWorkbenchInput(tool: WorkbenchTool | null, references: Array<{ slotKey?: string; resourceId?: string; uploading?: boolean; error?: string }>) {
    return tool?.inputContract?.slots.find((slot) => references.filter((reference) => reference.slotKey === slot.key && reference.resourceId && !reference.uploading && !reference.error).length < Math.max(slot.minCount, slot.required ? 1 : 0));
}

export function workbenchImageQuoteRequest(
    config: AiConfig,
    model: string,
    options: { size?: string; aspectRatio?: string; quality?: string; imageResolution?: string; count: number },
    slots: WorkbenchReferenceSlot[],
    references: ReadonlyArray<{ kind: string; slotKey?: string; resourceId?: string; uploading?: boolean; error?: string }>,
) {
    const images = references.filter((reference) => reference.kind === "image" && reference.resourceId && !reference.uploading && !reference.error);
    // 未上传商品原图时，按场景最低素材要求估价，不误用文生图档位。
    const imageCount = slots.reduce((count, slot) => {
        if (slot.mediaTypes.length !== 1 || slot.mediaTypes[0] !== "image") return count;
        return count + Math.max(0, Math.max(slot.minCount, slot.required ? 1 : 0) - images.filter((image) => image.slotKey === slot.key).length);
    }, images.length);
    const request = systemModelQuoteRequest(config, model, "image", { input: { textCount: 0, imageCount, videoCount: 0, audioCount: 0, characterCount: 0 } });
    // 工作台接口只接收这组图片参数；其他页面的扩展参数不能影响此处报价。
    if (request) request.intent.options = options;
    return request;
}
