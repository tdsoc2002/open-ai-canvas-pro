import { normalizeAudioFormatForConfig, normalizeAudioSpeedValue, normalizeAudioVoiceForConfig } from "@/lib/audio-generation";
import { currentGenerationBatchLimit } from "@/lib/generation-batch-limit";
import { videoDraftCapabilityFor } from "@/lib/model-capabilities";
import { audioModelForConnectionInput, type ModelInputSummary } from "@/lib/model-selection";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasGenerationMode, CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { applyNodeConfigPatch } from "./canvas-project-domain";
import { availableCanvasModel, readCanvasToolPreference, writeCanvasToolPreference } from "./canvas-tool-preferences";
import { canvasGenerationMode } from "./generation-contract";

// 只保留输出选项。提示词、声音指令、素材绑定和私有素材上传授权均留在节点上。
const fields = {
    image: ["size", "quality", "imageResolution", "imageParameters", "transparentBackground", "count"],
    video: ["size", "vquality", "seconds", "generateAudio", "watermark", "videoCount"],
    audio: ["audioMode", "audioVoice", "audioFormat", "audioSpeed", "audioLanguage", "audioDialect"],
    text: [],
} as const satisfies Record<CanvasGenerationMode, readonly (keyof CanvasNodeMetadata)[]>;

export function rememberGenerationChoice(mode: CanvasGenerationMode, model: string, patch?: Partial<CanvasNodeMetadata>) {
    if (!model) return;
    if (patch && !fields[mode].some((key) => patch[key] !== undefined)) return;
    writeCanvasToolPreference(`generate-${mode}-model`, model);
    if (!patch) return;
    for (const key of fields[mode]) {
        if (patch[key] !== undefined) writeCanvasToolPreference(`generate-${mode}-${key}`, String(patch[key]), model);
    }
}

export function generationOptionsForModel(config: AiConfig, mode: CanvasGenerationMode, model: string): Partial<CanvasNodeMetadata> {
    const options: Partial<CanvasNodeMetadata> = {};
    for (const key of fields[mode]) {
        const value = readCanvasToolPreference(`generate-${mode}-${key}`, model);
        if (value === null) continue;
        if (key === "count" || key === "videoCount") {
            const count = Number(value);
            const limit = key === "videoCount" ? Math.min(4, currentGenerationBatchLimit()) : currentGenerationBatchLimit();
            if (Number.isSafeInteger(count) && count > 0) options[key] = Math.min(count, limit);
        } else if (key === "seconds") {
            if (/^\d+$/.test(value) && Number.isSafeInteger(Number(value))) options.seconds = value;
        } else if (key === "generateAudio" || key === "watermark" || key === "transparentBackground") {
            if (value === "true" || value === "false") options[key] = value;
        } else if (key === "audioFormat") options.audioFormat = normalizeAudioFormatForConfig({ ...config, model }, value);
        else if (key === "audioSpeed") options.audioSpeed = normalizeAudioSpeedValue(value);
        else if (key === "audioVoice") options.audioVoice = normalizeAudioVoiceForConfig({ ...config, model }, value);
        else if (key === "audioMode") {
            if (value === "tts" || value === "unified_edit") options.audioMode = value;
        } else options[key] = value;
    }
    if (mode === "image" && options.size) options.imageSizeSource = "default";
    return options;
}

function preferredModel(config: AiConfig, mode: CanvasGenerationMode) {
    return availableCanvasModel(config, mode, readCanvasToolPreference(`generate-${mode}-model`));
}

export function preferredConnectedAudioModel(config: AiConfig, input: ModelInputSummary) {
    const audioModel = preferredModel(config, "audio");
    return audioModelForConnectionInput(audioModel ? { ...config, audioModel } : config, input);
}

export function withNewNodePreferences(node: CanvasNodeData, config: AiConfig, connectedAudioModel?: string) {
    const mode = node.type === "text" || node.type === "script" ? "text" : canvasGenerationMode(node.type);
    if (!mode) return node;
    const model = node.type === "script" ? availableCanvasModel(config, "text", readCanvasToolPreference("script-model")) : (connectedAudioModel ?? preferredModel(config, mode));
    if (!model) return node;
    const options = generationOptionsForModel(config, mode, model);
    if (mode === "video" && videoDraftCapabilityFor(config, model)) options.videoDraftMode = readCanvasToolPreference("generate-video-draft", model) === "true";
    if (node.metadata?.seconds !== undefined) options.seconds = node.metadata.seconds;
    if (connectedAudioModel) options.generationMode = "audio";
    return applyNodeConfigPatch(node, { ...options, model }, config);
}
