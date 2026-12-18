import type { ModelQuoteRequest } from "@/services/api/logical-models";
import { isTencentMpsProtocol, TENCENT_MPS_ERASE_SUBTITLES_PROTOCOL, VOLCENGINE_MEDIAKIT_ENHANCE_VIDEO_PROTOCOL, VOLCENGINE_MEDIAKIT_ERASE_SUBTITLE_REGION_PROTOCOL } from "@/lib/model-capabilities";
import { decodeChannelModel, modelDisplayName, modelOptionName, modelOptionsFromChannels, resolveModelChannel, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData, VideoSubtitleEraseRegion } from "@/types/canvas";
import type { ReferenceVideo } from "@/types/media";

export type VideoProcessingOperation = "enhance" | "depth" | "erase_subtitles";
export type FixedVideoProcessingOperation = Exclude<VideoProcessingOperation, "enhance">;
export type FixedVideoProcessingParams = { model: string; region?: VideoSubtitleEraseRegion };

export const fixedVideoProcessingTitle: Record<FixedVideoProcessingOperation, string> = { depth: "相对深度视频", erase_subtitles: "去字幕" };

export function videoProcessingModelLabel(config: AiConfig, model: string) {
    const label = modelDisplayName(config, model);
    const protocol = resolveModelRequestConfig(config, model).interfaceType;
    if (protocol === VOLCENGINE_MEDIAKIT_ENHANCE_VIDEO_PROTOCOL && !label.includes("大模型")) return `${label}（大模型版）`;
    return isTencentMpsProtocol(protocol) && !label.includes("腾讯") ? `${label}（腾讯云 MPS）` : label;
}

/** 处理工具各自只选择对应 operation 的系统模型，避免与普通生成或其他处理工具混用。 */
export function listVideoProcessingModels(config: AiConfig, operation: VideoProcessingOperation, selectRegion = false): string[] {
    return modelOptionsFromChannels(config.channels).filter((model) => {
        const decoded = decodeChannelModel(model);
        const channel = decoded ? config.channels.find((item) => item.id === decoded.channelId) : undefined;
        if (!channel || channel.scope !== "system" || channel.enabled === false) return false;
        const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(model));
        const video = cost?.capabilityConfig?.video;
        if (operation === "erase_subtitles" && (cost?.protocol === VOLCENGINE_MEDIAKIT_ERASE_SUBTITLE_REGION_PROTOCOL) !== selectRegion) return false;
        return cost?.capability === "video" && cost.available !== false && Boolean(video?.processing) && video?.defaultOperation === operation;
    });
}

export function videoProcessingSourceReference(node: CanvasNodeData): ReferenceVideo {
    const metadata = node.metadata || {};
    return {
        id: node.id,
        name: `${node.title || "video"}.mp4`,
        type: metadata.mimeType || "video/mp4",
        url: metadata.content || "",
        storageKey: metadata.storageKey,
        role: "reference",
        ...(metadata.bytes ? { bytes: metadata.bytes } : {}),
        ...(metadata.naturalWidth ? { width: metadata.naturalWidth } : {}),
        ...(metadata.naturalHeight ? { height: metadata.naturalHeight } : {}),
        ...(metadata.durationMs ? { durationMs: metadata.durationMs } : {}),
    };
}

export function fixedVideoProcessingSourceError(operation: FixedVideoProcessingOperation, node: CanvasNodeData, maxSourceSeconds: number) {
    if (!node.metadata?.storageKey && !node.metadata?.content) return `视频节点为空，无法${operation === "depth" ? "生成相对深度视频" : "去字幕"}`;
    if ((node.metadata.durationMs || 0) > maxSourceSeconds * 1000) return `源视频时长超过 ${maxSourceSeconds} 秒上限，请先截取片段`;
    return "";
}

export function fixedVideoProcessingTaskInput(options: {
    operation: FixedVideoProcessingOperation;
    config: AiConfig;
    params: FixedVideoProcessingParams;
    source: ReferenceVideo;
    sourceNodeId: string;
    projectId: string;
    nodeId: string;
    signal?: AbortSignal;
}) {
    const { operation, config, params, source, sourceNodeId, projectId, nodeId, signal } = options;
    return {
        projectId,
        nodeId,
        mode: "video" as const,
        prompt: params.region ? "框选去字幕" : fixedVideoProcessingTitle[operation],
        config: { ...config, model: params.model, videoModel: params.model, vquality: "", size: "", videoSeconds: String(Math.max(1, Math.ceil((source.durationMs || 1000) / 1000))), taskWorkflowProvider: "model" as const },
        referenceVideos: [source],
        signal,
        metadata: { sourceNodeId, videoEditOperation: operation, ...(params.region ? { subtitleEraseRegion: params.region } : {}) },
    };
}

export function fixedVideoProcessingQuoteRequest(operation: FixedVideoProcessingOperation, config: AiConfig, params: FixedVideoProcessingParams, sourceDurationMs?: number, sourceVideoResourceId?: string): ModelQuoteRequest | undefined {
    const channel = resolveModelChannel(config, params.model);
    if (channel.scope !== "system" || !params.model) return undefined;
    if (resolveModelRequestConfig(config, params.model).interfaceType === TENCENT_MPS_ERASE_SUBTITLES_PROTOCOL) {
        if (!sourceVideoResourceId) return undefined;
        return {
            channelId: channel.id,
            modelKey: modelOptionName(params.model),
            sourceVideoResourceId,
            intent: { capability: "video", operation, inputs: { video: 1 }, options: {} },
        };
    }
    if (!sourceDurationMs || sourceDurationMs <= 0) return undefined;
    return {
        channelId: channel.id,
        modelKey: modelOptionName(params.model),
        intent: { capability: "video", operation, inputs: { video: 1 }, options: { videoSeconds: Math.ceil(sourceDurationMs / 1000) } },
    };
}
