import { getNodeSpec } from "@/constant/canvas";
import { generationMediaTitlePrefix } from "@/lib/generation-asset-title";
import { isBuiltinCanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { canvasPromptSummaryText } from "./canvas-resource-references";

const COPY_SUFFIX = /(_copy\d+|\s+Copy)$/i;
const VERSION_SUFFIX = /\s*·\s*([A-Z])\s*$/;
const TITLE_MAX_LENGTH = 32;

/** 文本与音频的默认标题使用提示词摘要，避免显示原始 @ 引用令牌。 */
export function buildGenerationNodeTitle(prompt: string, fallback: string) {
    return canvasPromptSummaryText(prompt).slice(0, TITLE_MAX_LENGTH) || fallback;
}

type NumberedMediaKind = keyof typeof generationMediaTitlePrefix;

export function canvasMediaTitleNumber(title: string, kind: NumberedMediaKind) {
    const prefix = generationMediaTitlePrefix[kind];
    if (!title.startsWith(prefix)) return 0;
    const match = title.slice(prefix.length).match(/^([1-9]\d*)(?=$|_copy\d|\s+Copy$| · )/i);
    const number = Number(match?.[1]);
    return Number.isSafeInteger(number) ? number : 0;
}

export function nextCanvasMediaTitleNumber(nodes: readonly CanvasNodeData[], kind: NumberedMediaKind) {
    return nodes.reduce((max, node) => (node.type === kind ? Math.max(max, canvasMediaTitleNumber(node.title, kind)) : max), 0) + 1;
}

export function manualNodeTitle(node: CanvasNodeData | undefined) {
    if (!node?.title.trim()) return undefined;
    const metadata = node.metadata;
    if (metadata?.manualTitle !== undefined) return metadata.manualTitle ? node.title : undefined;
    if (metadata?.content || metadata?.storageKey || metadata?.taskId || metadata?.copiedFromNodeId || metadata?.versionOfNodeId) return undefined;
    return isBuiltinCanvasNodeType(node.type) && node.title !== getNodeSpec(node.type).title ? node.title : undefined;
}

export function buildImageGenerationNodeTitle(number: number, sourceNode?: CanvasNodeData) {
    const copySuffix = sourceNode?.title.replace(VERSION_SUFFIX, "").match(COPY_SUFFIX)?.[1] || "";
    const versionLabel = validVersionLabel(sourceNode?.metadata?.versionLabel) || sourceNode?.title.match(VERSION_SUFFIX)?.[1];
    return `${generationMediaTitlePrefix.image}${number}${copySuffix}${versionLabel ? ` · ${versionLabel}` : ""}`;
}

function validVersionLabel(value?: string) {
    const normalized = value?.trim().toUpperCase() || "";
    return /^[A-Z]$/.test(normalized) ? normalized : "";
}
