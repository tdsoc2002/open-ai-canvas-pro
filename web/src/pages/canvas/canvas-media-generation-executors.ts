import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canGenerateMediaInPlace, findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { buildGenerationNodeTitle, canvasMediaTitleNumber, manualNodeTitle, nextCanvasMediaTitleNumber } from "@/lib/canvas/canvas-generation-title";
import { generationMediaTitlePrefix } from "@/lib/generation-asset-title";
import { VIDEO_NODE_MAX_SIZE, canvasVideoReferenceSize, nodeSizeFromRatio, videoNodeSizeFromDimensions } from "@/lib/canvas/canvas-node-size";
import { nextCanvasVersionLabel } from "@/lib/canvas/canvas-layout";
import { buildAudioGenerationMetadata, buildVideoGenerationMetadata, generationReferenceUrls, isGenerationCanceled, resetGenerationTaskMetadata, runCanvasGenerationTaskToConsumer, videoDraftFinalResolutions } from "@/lib/canvas/canvas-project-generation";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { isGenerationTaskCapacityError } from "@/lib/canvas/canvas-generation-batch";
import { generationErrorMessage, generationFailureMetadata, isCanvasSyncPendingGenerationError } from "@/lib/generation-error";
import { clearPendingTaskCanvasMutation } from "@/services/api/task-center";
import { mediaVersionFieldsBeforeReplace } from "@/lib/canvas/canvas-media-versions";
import { markCanvasDeliveryFailure, restoreVideoDraftAfterUpgradeFailure } from "@/lib/canvas/canvas-task-state";
import { producedModelCandidateForGeneration } from "@/lib/canvas/produced-model";
import { isDoubaoAudioConfig, isEvoLinkSeedAudioConfig } from "@/lib/audio-generation";
import { preserveVideoSettings } from "@/lib/media-settings";
import { modelCapabilityConfigFor, videoProfileForOperation } from "@/lib/model-capabilities";
import { formatVideoResolutionLabel } from "@/lib/video-generation-options";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasNodeData, type CanvasNodeMetadata } from "@/types/canvas";

import type { CanvasGenerationExecution } from "./canvas-generation-executor-types";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;

export async function executeVideoGeneration({
    nodeId,
    sourceNode,
    canvasNodes,
    prompt,
    effectivePrompt,
    generationConfig,
    generationContext,
    controller,
    projectId,
    canvasConnections,
    setNodes,
    setConnections,
    startGenerationRequest,
    finishGenerationRequest,
    bindGenerationTask,
    applyGenerationTaskResult,
    registerPendingNodeIds,
    styleMetadata,
    skillMetadata,
    taskContext,
    retryContext,
    prepareMediaDelivery,
    showError,
}: CanvasGenerationExecution) {
    const draftMode = generationConfig.videoDraftMode === true;
    const videoBatchCount = draftMode ? 1 : Math.max(1, Math.min(4, Math.floor(Number(sourceNode?.metadata?.videoCount) || 1)));
    const sourceHasVideo = sourceNode?.type === CanvasNodeType.Video && Boolean(sourceNode.metadata?.content || sourceNode.metadata?.storageKey);
    const createDraftSibling = draftMode && sourceHasVideo;
    const reuseSourceNode = !createDraftSibling && canGenerateMediaInPlace(sourceNode, CanvasNodeType.Video);
    const isExistingVideoNode = sourceHasVideo && !reuseSourceNode;
    const videoId = reuseSourceNode ? nodeId : nanoid();
    const creationRootId = sourceNode?.type === CanvasNodeType.Video ? taskContext?.creationRootId || nodeId : videoId;
    const extraIds = Array.from({ length: Math.max(0, videoBatchCount - 1) }, () => nanoid());
    const targetIds = [videoId, ...extraIds];
    const versionRootId = isExistingVideoNode && sourceNode ? sourceNode.metadata?.versionOfNodeId || sourceNode.id : undefined;
    const parent = sourceNode?.position || { x: 0, y: 0 };
    const videoGenerationMetadata = buildVideoGenerationMetadata(sourceNode, generationContext, generationConfig);
    const resolvedVideoSize = resolveVideoGenerationNodeSize(sourceNode, canvasNodes, generationConfig, generationContext, videoGenerationMetadata);
    const spec = resolvedVideoSize || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const preserveSourceSize = Boolean(sourceNode?.metadata?.manualSize || sourceNode?.metadata?.freeResize || sourceNode?.metadata?.locked);
    const inPlaceSize = sourceNode && (preserveSourceSize || !resolvedVideoSize) ? { width: sourceNode.width, height: sourceNode.height } : spec;
    const inPlacePosition = sourceNode
        ? {
              x: sourceNode.position.x + sourceNode.width / 2 - inPlaceSize.width / 2,
              y: sourceNode.position.y + sourceNode.height / 2 - inPlaceSize.height / 2,
          }
        : parent;
    const reusedNode = reuseSourceNode ? canvasNodes.find((node) => node.id === nodeId) : undefined;
    const keptVideoTitle = manualNodeTitle(reusedNode);
    const keptVideoNumber = reusedNode ? canvasMediaTitleNumber(reusedNode.title, "video") : 0;
    let nextVideoNumber = nextCanvasMediaTitleNumber(canvasNodes, "video");
    const videoTitles = targetIds.map((_, index) => {
        if (keptVideoTitle) return videoBatchCount > 1 ? `${keptVideoTitle} · ${index + 1}` : keptVideoTitle;
        const number = index === 0 && keptVideoNumber ? keptVideoNumber : nextVideoNumber++;
        return `${generationMediaTitlePrefix.video}${number}`;
    });
    const buildTargetVideoNode = (id: string, index: number, inPlace: boolean): CanvasNodeData => ({
        id,
        type: CanvasNodeType.Video,
        title: videoTitles[index],
        position: inPlace
            ? inPlacePosition
            : {
                  x: reuseSourceNode ? inPlacePosition.x : parent.x + (sourceNode?.width || spec.width) + 96,
                  y: (reuseSourceNode ? inPlacePosition.y : parent.y) + index * ((inPlace ? inPlaceSize.height : spec.height) + 24),
              },
        width: inPlace ? inPlaceSize.width : spec.width,
        height: inPlace ? inPlaceSize.height : spec.height,
        metadata: {
            // 就地重生成不能继承旧任务的计时字段；媒体内容与提示词不在清理范围内。
            ...resetGenerationTaskMetadata(inPlace ? sourceNode?.metadata : undefined, NODE_STATUS_LOADING),
            creationRootId,
            manualTitle: Boolean(keptVideoTitle),
            ...(inPlace ? mediaVersionFieldsBeforeReplace(sourceNode) : {}),
            taskCreatedAt: new Date().toISOString(),
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            status: NODE_STATUS_LOADING,
            errorDetails: undefined,
            generationErrorCode: undefined,
            resourceReloadAvailable: undefined,
            failedPromptFingerprint: undefined,
            model: generationConfig.model,
            producedModelCandidate: producedModelCandidateForGeneration(generationConfig),
            size: generationConfig.size,
            seconds: generationConfig.videoSeconds,
            vquality: generationConfig.vquality,
            generateAudio: generationConfig.videoGenerateAudio,
            watermark: generationConfig.videoWatermark,
            videoCount: videoBatchCount > 1 ? videoBatchCount : undefined,
            references: generationReferenceUrls(generationContext),
            ...videoGenerationMetadata,
            videoDraftStage: draftMode ? "draft_generating" : undefined,
            videoDraftSourceTaskId: undefined,
            videoDraftResolution: undefined,
            videoDraftError: undefined,
            videoReferenceMode:
                sourceNode?.metadata?.videoReferenceMode ??
                (sourceNode?.type === CanvasNodeType.Video && videoGenerationMetadata.videoEditOperation === "reference_to_video" && !videoGenerationMetadata.videoStartFrameNodeId && !videoGenerationMetadata.videoEndFrameNodeId ? "all" : undefined),
            ...styleMetadata,
            ...skillMetadata,
        },
    });
    const videoNode = buildTargetVideoNode(videoId, 0, reuseSourceNode);
    const extraNodes = extraIds.map((id, idx) => buildTargetVideoNode(id, idx + 1, false));
    registerPendingNodeIds(targetIds);
    // 待生成版本先加入版本族，但只有成功结果才能替换当前主版本。
    setNodes((current) => {
        if (reuseSourceNode) {
            const placedExtras = extraNodes.map((extra, idx) => ({
                ...extra,
                position: findAvailableGenerationGroupPosition([...current, ...extraNodes.slice(0, idx)], extra.position, extra),
            }));
            return [...current.map((node) => (node.id === nodeId ? { ...node, ...videoNode } : node)), ...placedExtras];
        }
        if (createDraftSibling) return [...current, { ...videoNode, position: findAvailableGenerationGroupPosition(current, videoNode.position, videoNode) }];
        if (!isExistingVideoNode || !sourceNode) return [...current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode, ...extraNodes];
        const rootId = versionRootId!;
        const hasPrimaryVersion = current.some((node) => (node.metadata?.versionOfNodeId || node.id) === rootId && node.metadata?.versionPrimary);
        let working = current.map((node) => {
            if ((node.metadata?.versionOfNodeId || node.id) !== rootId) return node;
            return {
                ...node,
                metadata: {
                    ...node.metadata,
                    versionOfNodeId: rootId,
                    versionLabel: node.metadata?.versionLabel || "A",
                    versionPrimary: node.metadata?.versionPrimary || (!hasPrimaryVersion && node.id === sourceNode.id),
                    status: node.id === nodeId ? NODE_STATUS_SUCCESS : node.metadata?.status,
                },
            };
        });
        for (const candidate of [videoNode, ...extraNodes]) {
            const nextLabel = nextCanvasVersionLabel(rootId, working);
            working = [...working, { ...candidate, metadata: { ...candidate.metadata, versionOfNodeId: rootId, versionLabel: nextLabel, versionPrimary: false } }];
        }
        return working;
    });
    // 重新生成已有视频时，新节点继承源视频的上游连接，与源视频保持并行关系，而不是作为其下游子节点。
    const newTargetIds = reuseSourceNode ? extraIds : targetIds;
    if (newTargetIds.length) {
        setConnections((current) => {
            if (!isExistingVideoNode && !reuseSourceNode) return [...current, ...newTargetIds.map((targetId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: targetId }))];
            const upstream = canvasConnections.filter((connection) => connection.toNodeId === nodeId);
            return [...current, ...newTargetIds.flatMap((targetId) => upstream.map((connection) => ({ ...connection, id: nanoid(), toNodeId: targetId })))];
        });
    }

    const singleTaskConfig = { ...generationConfig, count: "1" };
    const operations = await prepareMediaDelivery(targetIds);
    if (controller.signal.aborted) return;
    targetIds.forEach((targetId) => startGenerationRequest(targetId, nodeId, nodeId, controller));
    const targets = [videoNode, ...extraNodes];
    const results = await Promise.allSettled(
        targets.map((target, index) =>
            runCanvasGenerationTaskToConsumer(
                {
                    projectId,
                    nodeId: target.id,
                    ...retryContext,
                    clientOperationId: operations[index],
                    mode: "video",
                    prompt: effectivePrompt,
                    config: singleTaskConfig,
                    referenceImages: generationContext.referenceImages,
                    referenceVideos: generationContext.referenceVideos,
                    referenceAudios: generationContext.referenceAudios,
                    signal: controller.signal,
                    metadata: {
                        assetTitle: target.title,
                        sourceNodeId: nodeId,
                        ...taskContext,
                        creationRootId,
                        creationTitle: sourceNode?.type === CanvasNodeType.Video ? sourceNode.title : videoNode.title,
                        creationParentRootId: sourceNode?.type === CanvasNodeType.Image ? taskContext?.creationRootId : taskContext?.creationParentRootId,
                        resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                        resolvedCharacterVoices: generationContext.resolvedCharacterVoices,
                        promptTemplateOperation: sourceNode?.metadata?.promptTemplateOperation,
                        promptTemplateVariables: sourceNode?.metadata?.promptTemplateVariables,
                        ...videoGenerationMetadata,
                        ...styleMetadata,
                        ...skillMetadata,
                        serverDelivery: true,
                    },
                },
                {
                    bindTask: (task) => bindGenerationTask(target.id, task),
                    consumeTask: (task) => applyGenerationTaskResult(target.id, task),
                },
            ).finally(() => finishGenerationRequest(target.id, controller)),
        ),
    );
    const failed = results.flatMap((result, index) => (result.status === "rejected" ? [{ targetId: targets[index].id, index, reason: result.reason }] : []));
    if (!failed.length || controller.signal.aborted) return;
    if (targets.length === 1 && isGenerationTaskCapacityError(failed[0].reason)) throw failed[0].reason;
    const failureByTarget = new Map(failed.map((item) => [item.targetId, item]));
    const first = failed.find(({ reason }) => !isGenerationCanceled(reason));
    if (first) showError(generationFailureMetadata(first.reason, prompt).errorDetails);
    setNodes((current) =>
        current.map((node) => {
            const failure = failureByTarget.get(node.id);
            return failure ? markCanvasDeliveryFailure(node, operations[failure.index], generationFailureMetadata(failure.reason, prompt), isGenerationCanceled(failure.reason)) : node;
        }),
    );
}

export async function executeVideoDraftUpgrade(
    {
        nodeId,
        generationConfig,
        sourceNode,
        controller,
        projectId,
        taskContext,
        setNodes,
        bindGenerationTask,
        applyGenerationTaskResult,
        showError,
        prepareMediaDelivery,
    }: Pick<CanvasGenerationExecution, "nodeId" | "generationConfig" | "sourceNode" | "controller" | "projectId" | "taskContext" | "setNodes" | "bindGenerationTask" | "applyGenerationTaskResult" | "showError" | "prepareMediaDelivery">,
    draftSourceTaskId: string,
    resolution: string,
) {
    const label = formatVideoResolutionLabel(resolution);
    if (!videoDraftFinalResolutions(generationConfig, generationConfig.model).includes(resolution)) throw new Error(`当前渠道未开放 ${label} 成片`);
    const upgradeConfig = { ...generationConfig, vquality: resolution, videoDraftMode: false };
    setNodes((current) =>
        current.map((node) => {
            if (node.id !== nodeId || node.metadata?.videoDraftStage !== "draft_ready" || node.metadata.videoDraftSourceTaskId !== draftSourceTaskId) return node;
            return {
                ...node,
                metadata: {
                    ...resetGenerationTaskMetadata(node.metadata, "loading"),
                    ...mediaVersionFieldsBeforeReplace(node),
                    videoDraftStage: "final_generating" as const,
                    videoDraftError: undefined,
                    vquality: resolution,
                },
            };
        }),
    );
    let operationId: string | undefined;
    try {
        [operationId] = await prepareMediaDelivery([nodeId]);
        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
        await runCanvasGenerationTaskToConsumer(
            {
                projectId,
                nodeId,
                clientOperationId: operationId,
                mode: "video",
                prompt: `生成 ${label} 成片`,
                config: upgradeConfig,
                referenceImages: [],
                referenceVideos: [],
                referenceAudios: [],
                signal: controller.signal,
                metadata: {
                    assetTitle: sourceNode?.title || "Generated Video",
                    sourceNodeId: nodeId,
                    source: "canvas_video",
                    ...taskContext,
                    videoDraftSourceTaskId: draftSourceTaskId,
                    serverDelivery: true,
                },
            },
            {
                bindTask: (task) => bindGenerationTask(nodeId, task),
                consumeTask: (task) => applyGenerationTaskResult(nodeId, task),
            },
        );
    } catch (error) {
        const canceled = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
        const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : `${label} 成片生成失败`;
        if (!canceled) showError(details);
        setNodes((current) =>
            current.map((node) => {
                const meta = node.metadata;
                if (node.id !== nodeId || meta?.videoDraftStage !== "final_generating" || meta.videoDraftSourceTaskId !== draftSourceTaskId || (operationId && meta.taskClientOperationId !== operationId)) return node;
                if (!meta.taskId && operationId) clearPendingTaskCanvasMutation(operationId);
                if (meta.taskId && meta.taskStatus !== "failed" && meta.taskStatus !== "cancelled") return node;
                return { ...node, metadata: restoreVideoDraftAfterUpgradeFailure(meta, details) };
            }),
        );
    }
}

export async function executeAudioGeneration({
    nodeId,
    sourceNode,
    canvasNodes,
    prompt,
    effectivePrompt,
    generationConfig,
    generationContext,
    controller,
    projectId,
    setNodes,
    setConnections,
    startGenerationRequest,
    finishGenerationRequest,
    bindGenerationTask,
    applyGenerationTaskResult,
    registerPendingNodeIds,
    taskContext,
    skillMetadata,
    retryContext,
    prepareMediaDelivery,
}: CanvasGenerationExecution) {
    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
    // 空音频节点与已有生成结果都原位产出；旧音频进入版本历史，生成期间仍可试听。
    const reuseSourceNode = canGenerateMediaInPlace(sourceNode, CanvasNodeType.Audio);
    const isExistingAudioNode = sourceNode?.type === CanvasNodeType.Audio && Boolean(sourceNode.metadata?.content);
    const audioId = reuseSourceNode ? nodeId : nanoid();
    const parent = sourceNode?.position || { x: 0, y: 0 };
    const keptAudioTitle = reuseSourceNode ? manualNodeTitle(canvasNodes.find((node) => node.id === nodeId)) : undefined;
    const audioNode: CanvasNodeData = {
        id: audioId,
        type: CanvasNodeType.Audio,
        title: keptAudioTitle ?? buildGenerationNodeTitle(effectivePrompt, "Generated Audio"),
        position: reuseSourceNode ? sourceNode!.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
        width: reuseSourceNode ? sourceNode!.width : spec.width,
        height: reuseSourceNode ? sourceNode!.height : spec.height,
        metadata: {
            ...(reuseSourceNode && isExistingAudioNode ? { ...resetGenerationTaskMetadata(sourceNode?.metadata, NODE_STATUS_LOADING), ...mediaVersionFieldsBeforeReplace(sourceNode) } : {}),
            manualTitle: Boolean(keptAudioTitle),
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            status: NODE_STATUS_LOADING,
            ...buildAudioGenerationMetadata(generationConfig),
            ...skillMetadata,
        },
    };
    registerPendingNodeIds([audioId]);
    setNodes((current) =>
        reuseSourceNode ? current.map((node) => (node.id === nodeId ? { ...node, ...audioNode } : node)) : [...current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode],
    );
    if (!reuseSourceNode && !isExistingAudioNode) setConnections((current) => [...current, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);

    const [operationId] = await prepareMediaDelivery([audioId]);
    if (controller.signal.aborted) return;
    startGenerationRequest(audioId, nodeId, nodeId, controller);
    try {
        await runCanvasGenerationTaskToConsumer(
            {
                projectId,
                nodeId: audioId,
                ...retryContext,
                clientOperationId: operationId,
                ...canvasAudioGenerationInput(generationConfig, effectivePrompt, generationContext),
                signal: controller.signal,
                metadata: {
                    assetTitle: audioNode.title,
                    sourceNodeId: nodeId,
                    ...taskContext,
                    ...(sourceNode?.metadata?.audioVoiceBindings?.length ? { audioVoiceBindings: sourceNode.metadata.audioVoiceBindings } : {}),
                    resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                    resolvedCharacterVoiceKey: generationContext.resolvedCharacterVoices[0]?.voiceKey,
                    ...skillMetadata,
                    serverDelivery: true,
                },
            },
            {
                bindTask: (task) => bindGenerationTask(audioId, task),
                consumeTask: (task) => applyGenerationTaskResult(audioId, task),
            },
        );
    } finally {
        finishGenerationRequest(audioId, controller);
    }
}

export function resolveVideoGenerationNodeSize(
    sourceNode: CanvasNodeData | undefined,
    canvasNodes: CanvasNodeData[],
    generationConfig: AiConfig,
    generationContext: Pick<CanvasGenerationExecution["generationContext"], "referenceImages" | "referenceVideos"> | undefined,
    videoGenerationMetadata?: Pick<CanvasNodeMetadata, "videoEditOperation" | "videoStartFrameNodeId">,
) {
    const operation = videoGenerationMetadata?.videoEditOperation;
    const protocol = resolveModelRequestConfig(generationConfig, generationConfig.model).interfaceType;
    const modelProfile = modelCapabilityConfigFor(generationConfig, generationConfig.model).video;
    const operationProfile = modelProfile && operation ? videoProfileForOperation(modelProfile, operation) : modelProfile;
    const followsSourceVideo = operation === "extend" || operation === "enhance" || operation === "depth" || operation === "erase_subtitles" || (operation === "inpaint" && (protocol === "tencent-vod-vs" || !operationProfile?.ratios.length));
    const effectiveSize = operationProfile ? preserveVideoSettings(operationProfile, { ratio: generationConfig.size }, protocol).ratio : generationConfig.size;
    const requestedVideoSize = followsSourceVideo ? null : nodeSizeFromRatio(effectiveSize, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
    if (requestedVideoSize) return requestedVideoSize;
    return resolveReferenceVideoNodeSize(sourceNode, canvasNodes, generationContext, videoGenerationMetadata?.videoStartFrameNodeId);
}

function resolveReferenceVideoNodeSize(
    sourceNode: CanvasNodeData | undefined,
    canvasNodes: CanvasNodeData[],
    generationContext: Pick<CanvasGenerationExecution["generationContext"], "referenceImages" | "referenceVideos"> | undefined,
    startFrameNodeId?: string,
) {
    if (generationContext?.referenceVideos.length) {
        const video = generationContext.referenceVideos[0];
        const size = videoNodeSizeFromDimensions(video.width, video.height) || canvasVideoReferenceSize(canvasNodes.find((node) => node.id === video.id));
        if (size) return size;
    }
    if (generationContext?.referenceImages.length) {
        const image = (startFrameNodeId ? generationContext.referenceImages.find((item) => item.id === startFrameNodeId) : undefined) || generationContext.referenceImages[0];
        const size = videoNodeSizeFromDimensions(image.width, image.height) || canvasVideoReferenceSize(canvasNodes.find((node) => node.id === image.id));
        if (size) return size;
    }
    return sourceNode?.type === CanvasNodeType.Video ? canvasVideoReferenceSize(sourceNode) : null;
}

export function canvasAudioGenerationInput(config: AiConfig, prompt: string, { referenceAudios, referenceImages }: CanvasGenerationExecution["generationContext"]) {
    return {
        mode: "audio" as const,
        config,
        prompt: doubaoAudioPrompt(config, prompt, referenceAudios.length, referenceImages.length),
        referenceImages,
        referenceAudios,
    };
}

function doubaoAudioPrompt(config: CanvasGenerationExecution["generationConfig"], prompt: string, audioCount: number, imageCount: number) {
    if (isEvoLinkSeedAudioConfig(config)) {
        if (audioCount <= 0) return prompt;
        const next = prompt.replace(/@(音频|Audio|audio)(\d+)/g, "@audio$2");
        const missing = Array.from({ length: audioCount }, (_, index) => `@audio${index + 1}`).filter((marker) => !next.includes(marker));
        return missing.length ? `${missing.join(" ")} ${next}` : next;
    }
    if (config.audioMode === "tts") return prompt;
    if (!isDoubaoAudioConfig(config)) return prompt;
    // 参考图片模式的 text_prompt 只保留要合成的文本，图片走 references。
    if (imageCount > 0)
        return prompt
            .replace(/@(图片|音频|视频|绘图|角色|文本)\d+/g, " ")
            .replace(/[ \t]{2,}/g, " ")
            .trim();
    if (audioCount <= 0) return prompt;
    // 官方参考音频用 @Audio1、@Audio2，和 references 的顺序一致。画布里的 @音频N 只是编辑器槽位。
    const next = prompt.replace(/@音频(\d+)/g, "@Audio$1");
    const missing = Array.from({ length: audioCount }, (_, index) => `@Audio${index + 1}`).filter((marker) => !next.includes(marker));
    return missing.length ? `${missing.join(" ")} ${next}` : next;
}
