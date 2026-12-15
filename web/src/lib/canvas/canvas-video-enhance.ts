import { DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS, TACK2AI_VIDEO_UPSCALE_PROTOCOL, TENCENT_MPS_ENHANCE_PROTOCOL, modelCapabilityConfigFor, supportsMediaKit2KSource, type VideoProcessingConfig } from "@/lib/model-capabilities";
import { normalizeVideoResolution } from "@/lib/video-generation-options";
import type { ModelQuoteRequest } from "@/services/api/logical-models";
import { modelOptionName, resolveModelChannel, resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { ReferenceVideo } from "@/types/media";

/** 与后端 VideoProcessingOperationEnhance 一致。 */
export const VIDEO_ENHANCE_OPERATION = "enhance";

export type VideoEnhanceBitrateLevel = "low" | "medium" | "high";

export type VideoEnhanceParams = {
    model: string;
    resolution: string;
    /** 仅 fpsPolicy=user_select 时有值；保持原帧率时不发送。 */
    fps?: number;
    bitrateLevel?: VideoEnhanceBitrateLevel;
    bitrate?: number;
    scale?: number;
    enhancementStrength?: number;
};

export function videoEnhanceProfile(config: AiConfig, model: string) {
    const video = modelCapabilityConfigFor(config, model).video;
    const processing: VideoProcessingConfig = video?.processing || { fpsPolicy: "keep_source" };
    const protocol = resolveModelRequestConfig(config, model).interfaceType;
    const tencentMps = protocol === TENCENT_MPS_ENHANCE_PROTOCOL;
    const templateOutput = tencentMps && !video?.resolutions?.length;
    const topaz = protocol === TACK2AI_VIDEO_UPSCALE_PROTOCOL;
    return {
        topaz,
        templateOutput,
        supportsBitrate: !tencentMps && !topaz,
        resolutions: templateOutput || topaz ? [] : video?.resolutions?.length ? video.resolutions : ["720p", "1080p", "2k", "4k"],
        defaultResolution: templateOutput || topaz ? "" : video?.defaultResolution || "1080p",
        processing,
        maxSourceSeconds: processing.maxSourceSeconds || DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS,
        sourceSize: tencentMps || topaz ? null : supportsMediaKit2KSource(protocol) ? { maxShort: 1440, maxLong: 2560 } : { maxShort: 1080, maxLong: 1920 },
    };
}

/** 目标分辨率档对应的短边像素，用于置灰低于源视频的档位。 */
export function videoEnhanceResolutionShortEdge(resolution: string) {
    const numeric = Number.parseInt(normalizeVideoResolution(resolution), 10);
    return Number.isFinite(numeric) ? numeric : 0;
}

export function videoEnhanceSourceError(node: CanvasNodeData, maxSourceSeconds: number, sourceSize: { maxShort: number; maxLong: number } | null = { maxShort: 1080, maxLong: 1920 }) {
    const metadata = node.metadata;
    if (!metadata?.storageKey && !metadata?.content) return "视频节点为空，无法画质增强";
    const durationMs = metadata.durationMs || 0;
    if (durationMs > maxSourceSeconds * 1000) return `源视频时长超过 ${maxSourceSeconds} 秒上限，请先截取片段后再增强`;
    const width = metadata.naturalWidth || 0;
    const height = metadata.naturalHeight || 0;
    if (sourceSize && width > 0 && height > 0) {
        const short = Math.min(width, height);
        const long = Math.max(width, height);
        if (short < 360 || short > sourceSize.maxShort || long > sourceSize.maxLong) {
            return `当前模型不支持此尺寸，请调整源视频尺寸或更换视频。\n短边需为 360–${sourceSize.maxShort} 像素，长边最多 ${sourceSize.maxLong} 像素。`;
        }
    }
    return "";
}

/** 生成任务配置：只覆盖模型与分辨率；时长和帧率档由后端按源资源重算。 */
export function videoEnhanceGenerationConfig(config: AiConfig, params: VideoEnhanceParams, sourceDurationMs?: number): AiConfig {
    const seconds = Math.max(1, Math.ceil((sourceDurationMs || 1000) / 1000));
    return { ...config, model: params.model, videoModel: params.model, vquality: params.resolution, videoSeconds: String(seconds), taskWorkflowProvider: "model" };
}

export function videoEnhanceProviderOptions(config: AiConfig, params: VideoEnhanceParams) {
    const protocol = resolveModelRequestConfig(config, params.model).interfaceType;
    const options: Record<string, unknown> = {};
    if (protocol === TACK2AI_VIDEO_UPSCALE_PROTOCOL) {
        if (params.scale !== undefined) options.scale = params.scale;
        if (params.enhancementStrength !== undefined) options.enhancement_strength = params.enhancementStrength;
        return { [protocol]: options };
    }
    if (params.fps) options.fps = params.fps;
    if (params.bitrate) options.bitrate = params.bitrate;
    else if (params.bitrateLevel) options.bitrate_level = params.bitrateLevel;
    return protocol ? { [protocol]: options } : {};
}

/** 新节点与重试共用的任务输入；prompt 由后端按处理模型重建，这里仅作展示。 */
export function videoEnhanceTaskInput(options: { config: AiConfig; params: VideoEnhanceParams; source: ReferenceVideo; sourceNodeId: string; projectId: string; nodeId: string; signal?: AbortSignal }) {
    const { config, params, source, sourceNodeId, projectId, nodeId, signal } = options;
    return {
        projectId,
        nodeId,
        mode: "video" as const,
        prompt: params.resolution ? `画质增强（${params.resolution}）` : "画质增强",
        config: videoEnhanceGenerationConfig(config, params, source.durationMs),
        referenceVideos: [source],
        signal,
        metadata: { sourceNodeId, videoEditOperation: VIDEO_ENHANCE_OPERATION, providerOptions: videoEnhanceProviderOptions(config, params) },
    };
}

export function videoEnhanceQuoteRequest(config: AiConfig, params: VideoEnhanceParams, source: { resourceId?: string; durationMs?: number }): ModelQuoteRequest | undefined {
    const channel = resolveModelChannel(config, params.model);
    if (channel.scope !== "system" || !params.model) return undefined;
    const topaz = resolveModelRequestConfig(config, params.model).interfaceType === TACK2AI_VIDEO_UPSCALE_PROTOCOL;
    const needsSource = topaz || Boolean(params.resolution);
    if (needsSource && !source.resourceId) return undefined;
    return {
        channelId: channel.id,
        modelKey: modelOptionName(params.model),
        ...(needsSource ? { sourceVideoResourceId: source.resourceId, outputFps: params.fps } : {}),
        intent: {
            capability: "video",
            operation: VIDEO_ENHANCE_OPERATION,
            inputs: { video: 1 },
            options: topaz ? {} : params.resolution ? { vquality: params.resolution } : { videoSeconds: Math.max(1, Math.ceil((source.durationMs || 1000) / 1000)) },
        },
    };
}
