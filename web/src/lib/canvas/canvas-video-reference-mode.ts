import { modelCapabilityConfigFor, videoProfileForOperation, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import { inferVideoOperation, modelCompatibilityError, type ModelInputSummary } from "@/lib/model-selection";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type CanvasVideoEditOperation, type CanvasVideoReferenceMode } from "@/types/canvas";
import type { CanvasResourceKind } from "./canvas-resource-references";

export const VIDEO_FRAME_MENTION_ISSUE = "提示词引用了首尾帧以外的素材，请调整引用或切换到全能参考";
export const VIDEO_FRAME_MEDIA_ISSUE = "图生视频和首尾帧只接受图片";
export const VIDEO_IMAGE_MENTION_ISSUE = "提示词引用了首帧以外的素材，请调整引用或切换到全能参考";
export const VIDEO_TEXT_MENTION_ISSUE = "提示词引用了参考素材，请移除引用或切换到全能参考";
export const VIDEO_ALL_EMPTY_ISSUE = "请上传或连接参考素材，或切换到文生视频";
export const VIDEO_EDIT_EMPTY_ISSUE = "请上传或连接待编辑视频";
export const VIDEO_EXTEND_EMPTY_ISSUE = "请上传或连接待续写视频";
export const VIDEO_VIDEO_MODE_AUDIO_ISSUE = "当前模式不支持参考音频，请移除音频引用或切换到全能参考";

const VIDEO_EDIT_OPERATIONS: readonly CanvasVideoEditOperation[] = ["inpaint", "replace_element", "camera_motion", "style_transfer"];
const EXPLICIT_VIDEO_MODES = new Set<CanvasVideoReferenceMode>(["text", "all", "image", "frames", "edit", "extend"]);

export function isVideoFrameReferenceMode(mode: CanvasVideoReferenceMode | undefined): mode is "image" | "frames" {
    return mode === "image" || mode === "frames";
}

export function isIncompatibleVideoFrameMedia(kind: CanvasResourceKind | "table_data" | null | undefined) {
    return kind === "video" || kind === "audio" || kind === "character";
}

export function isVideoReferenceConnectionSource(node: CanvasNodeData | undefined) {
    return node?.type === CanvasNodeType.Video && node.metadata?.workflowKind !== "character";
}

export function videoFrameMentionIssue(mode: CanvasVideoReferenceMode | undefined) {
    if (mode === "text") return VIDEO_TEXT_MENTION_ISSUE;
    if (mode === "image") return VIDEO_IMAGE_MENTION_ISSUE;
    if (mode === "edit" || mode === "extend") return VIDEO_VIDEO_MODE_AUDIO_ISSUE;
    return VIDEO_FRAME_MENTION_ISSUE;
}

export function canvasVideoFrameNodeIds(metadata: CanvasNodeMetadata | undefined, mode?: CanvasVideoReferenceMode) {
    if (mode === "image") return [metadata?.videoStartFrameNodeId].filter((id): id is string => Boolean(id));
    return [metadata?.videoStartFrameNodeId, ...(metadata?.videoMiddleFrameNodeIds ?? []), metadata?.videoEndFrameNodeId].filter((id): id is string => Boolean(id));
}

export function usesProjectedVideoReferences(node: CanvasNodeData | undefined) {
    const metadata = node?.metadata;
    return metadata?.dramaRef?.kind === "segment" && !metadata.videoReferenceMode && Boolean(metadata.videoStartFrameNodeId || metadata.videoEndFrameNodeId);
}

export function canvasVideoReferenceMode(node: CanvasNodeData | undefined, hasMedia: boolean, hasVideoReference = false): CanvasVideoReferenceMode | undefined {
    if (node?.type !== CanvasNodeType.Video) return undefined;
    const { videoReferenceMode, videoEditOperation, videoStartFrameNodeId, videoEndFrameNodeId } = node.metadata ?? {};
    if (videoEditOperation && !["text_to_video", "reference_to_video", "image_to_video", "audio_to_video", "extend", ...VIDEO_EDIT_OPERATIONS].includes(videoEditOperation)) return undefined;
    if (videoReferenceMode && EXPLICIT_VIDEO_MODES.has(videoReferenceMode)) return hasVideoReference && isVideoFrameReferenceMode(videoReferenceMode) ? "all" : videoReferenceMode;
    if (videoEditOperation === "extend") return "extend";
    if (videoEditOperation && VIDEO_EDIT_OPERATIONS.includes(videoEditOperation)) return "edit";
    if (usesProjectedVideoReferences(node)) return "all";
    if (!videoReferenceMode && videoEditOperation !== "reference_to_video" && (videoStartFrameNodeId || videoEndFrameNodeId)) {
        return hasVideoReference ? "all" : videoEndFrameNodeId ? "frames" : "image";
    }
    return hasMedia ? "all" : "text";
}

export function canvasVideoOperation(node: CanvasNodeData | undefined, input: ModelInputSummary): CanvasVideoEditOperation | undefined {
    const hasVisual = input.imageCount + input.characterCount + input.videoCount > 0;
    const hasAudio = input.audioCount > 0;
    const mode = canvasVideoReferenceMode(node, hasVisual || hasAudio, input.videoCount > 0);
    if (!mode) return node?.metadata?.videoEditOperation;
    if (mode === "edit") return canvasVideoEditOperation(node);
    if (usesProjectedVideoReferences(node)) return inferVideoOperation(input);
    return videoReferenceOperation(mode, hasVisual, hasAudio);
}

export function canvasVideoEditOperation(node: CanvasNodeData | undefined): CanvasVideoEditOperation {
    const operation = node?.metadata?.videoEditOperation;
    return operation && VIDEO_EDIT_OPERATIONS.includes(operation) ? operation : "inpaint";
}

export function videoReferenceOperation(mode: CanvasVideoReferenceMode, hasVisual: boolean, hasAudio = false): CanvasVideoEditOperation {
    if (mode === "text") return "text_to_video";
    if (isVideoFrameReferenceMode(mode)) return "image_to_video";
    if (mode === "edit") return "inpaint";
    if (mode === "extend") return "extend";
    return hasVisual || !hasAudio ? "reference_to_video" : "audio_to_video";
}

function isSingleFrameImageToVideo(profile: VideoCapabilityConfig) {
    const roles = profile.modeLimits?.image_to_video?.inputRoles;
    return videoProfileForOperation(profile, "image_to_video").references.maxImages === 1 || Boolean(roles?.length && !roles.includes("last_frame"));
}

export function canvasVideoModelEditOperation(profile?: VideoCapabilityConfig, preferred?: CanvasVideoEditOperation) {
    if (!profile || profile.references.maxVideos < 1) return undefined;
    if (preferred && VIDEO_EDIT_OPERATIONS.includes(preferred) && profile.operations.includes(preferred)) return preferred;
    return VIDEO_EDIT_OPERATIONS.find((operation) => profile.operations.includes(operation));
}

export function canvasVideoModesForModel(profile?: VideoCapabilityConfig): CanvasVideoReferenceMode[] {
    if (!profile) return [];
    const { operations } = profile;
    const modes: CanvasVideoReferenceMode[] = [];
    if (operations.includes("text_to_video")) modes.push("text");
    if (operations.includes("reference_to_video") || operations.includes("audio_to_video")) modes.push("all");
    if (operations.includes("image_to_video") && videoProfileForOperation(profile, "image_to_video").references.maxImages > 0) {
        const declaredModes = profile.tack2ai?.modes;
        if (!declaredModes?.length || declaredModes.includes("image_to_video")) modes.push("image");
        if ((!declaredModes?.length || declaredModes.includes("first_last_frame")) && !isSingleFrameImageToVideo(profile)) modes.push("frames");
    }
    if (canvasVideoModelEditOperation(profile)) modes.push("edit");
    return modes;
}

export function canvasVideoModeForModelSwitch(profile: VideoCapabilityConfig, current: CanvasVideoReferenceMode, input: ModelInputSummary, connectedImages: number) {
    const modes = canvasVideoModesForModel(profile);
    if (modes.includes(current)) return current;
    if (modes.includes("all")) return "all";

    const { imageCount, videoCount, audioCount, characterCount } = input;
    if (!videoCount && !audioCount && !characterCount && imageCount === connectedImages) {
        if (imageCount === 2 && modes.includes("frames")) return "frames";
        if (imageCount === 1 && modes.includes("image")) return "image";
        if (imageCount === 0 && modes.includes("text")) return "text";
    }
    if (videoCount > 0 && audioCount === 0 && modes.includes("edit")) return "edit";
    return modes.find((mode) => videoReferenceOperation(mode, false) === profile.defaultOperation) ?? modes[0];
}

type VideoModeChoice = { mode: CanvasVideoReferenceMode; operation: CanvasVideoEditOperation; input: ModelInputSummary };

export function canvasVideoModelModeIssue(config: AiConfig, model: string, { mode, operation, input }: VideoModeChoice) {
    const profile = modelCapabilityConfigFor(config, model).video;
    if (mode === "edit" && !profile?.operations.includes(operation)) {
        return profile?.operations.includes("reference_to_video") ? "支持全能参考，暂不支持视频编辑" : "不支持视频编辑";
    }
    if (!profile?.operations.includes(operation)) return "不支持当前生成模式";
    if (mode === "edit" && profile.references.maxVideos < 1) return "不支持参考视频";
    if (isVideoFrameReferenceMode(mode) && !canvasVideoModesForModel(profile).includes(mode)) return mode === "frames" ? "不支持首尾帧" : "不支持首帧图片";
    return modelCompatibilityError(config, model, { capability: "video", input, videoOperation: operation });
}

export function canvasVideoFrameIssue(metadata: CanvasNodeMetadata | undefined, imageIds: readonly string[], mode?: CanvasVideoReferenceMode, profile?: VideoCapabilityConfig) {
    const start = metadata?.videoStartFrameNodeId;
    const end = mode === "image" || metadata?.videoReferenceMode === "image" ? undefined : metadata?.videoEndFrameNodeId;
    const lastOnly = mode === "frames" && profile?.references.allowLastFrameOnly && end && !metadata?.videoMiddleFrameNodeIds?.length;
    if (!start && !lastOnly && (!end || isVideoFrameReferenceMode(metadata?.videoReferenceMode))) return "请选择首帧图片";
    if (start && !imageIds.includes(start)) return "首帧图片已断开，请重新选择";
    if (end && !imageIds.includes(end)) return "尾帧图片已断开，请重新选择或移除尾帧";
    if (start && start === end) return "首帧和尾帧不能使用同一张图片";
    if (mode === "frames") {
        const middle = metadata?.videoMiddleFrameNodeIds ?? [];
        if (middle.some((id) => !imageIds.includes(id))) return "中间帧图片已断开，请重新选择";
        if (new Set([start, ...middle, end].filter(Boolean)).size !== Number(Boolean(start)) + middle.length + Number(Boolean(end))) return "首帧、中间帧和尾帧须使用不同图片";
    }
    return "";
}

export function attachVideoFrameConnection(nodes: CanvasNodeData[], connections: readonly Pick<CanvasConnection, "fromNodeId" | "toNodeId">[], connection: Pick<CanvasConnection, "fromNodeId" | "toNodeId">): CanvasNodeData[] {
    const source = nodes.find((node) => node.id === connection.fromNodeId);
    const target = nodes.find((node) => node.id === connection.toNodeId);
    if (!source || !target || target.type !== CanvasNodeType.Video) return nodes;
    if (isVideoReferenceConnectionSource(source) && isVideoFrameReferenceMode(canvasVideoReferenceMode(target, false))) {
        const patch: Partial<CanvasNodeMetadata> = {
            videoReferenceMode: "all",
            videoEditOperation: "reference_to_video",
            videoStartFrameNodeId: undefined,
            videoEndFrameNodeId: undefined,
            videoMiddleFrameNodeIds: undefined,
        };
        return nodes.map((node) => (node.id === target.id ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
    }
    const isMediaSource = source.type === CanvasNodeType.Image || source.type === CanvasNodeType.Video || source.type === CanvasNodeType.Audio;
    if (!isMediaSource) return nodes;
    const mode = target.metadata?.videoReferenceMode;
    if (mode === "text") {
        const hasVisual =
            source.type !== CanvasNodeType.Audio ||
            connections.some((item) => {
                if (item.toNodeId !== target.id) return false;
                const candidate = nodes.find((node) => node.id === item.fromNodeId);
                return candidate?.type === CanvasNodeType.Image || candidate?.type === CanvasNodeType.Video;
            });
        return nodes.map((node) => (node.id === target.id ? { ...node, metadata: { ...node.metadata, videoReferenceMode: "all", videoEditOperation: hasVisual ? "reference_to_video" : "audio_to_video" } } : node));
    }
    if (source.type !== CanvasNodeType.Image || source.metadata?.workflowKind === "character" || !isVideoFrameReferenceMode(mode)) return nodes;
    const connectedImageIds = new Set(
        [...connections, connection]
            .filter((item) => item.toNodeId === target.id)
            .map((item) => item.fromNodeId)
            .filter((id) => {
                const candidate = nodes.find((node) => node.id === id);
                return candidate?.type === CanvasNodeType.Image && candidate.metadata?.workflowKind !== "character";
            }),
    );
    const start = target.metadata?.videoStartFrameNodeId;
    const end = target.metadata?.videoEndFrameNodeId;
    const patch: Partial<CanvasNodeMetadata> | undefined =
        !start || !connectedImageIds.has(start) ? (end === source.id ? undefined : { videoStartFrameNodeId: source.id }) : mode === "frames" && (!end || !connectedImageIds.has(end)) && start !== source.id ? { videoEndFrameNodeId: source.id } : undefined;
    if (!patch) return nodes;
    return nodes.map((node) => (node.id === target.id ? { ...node, metadata: { ...node.metadata, ...patch } } : node));
}
