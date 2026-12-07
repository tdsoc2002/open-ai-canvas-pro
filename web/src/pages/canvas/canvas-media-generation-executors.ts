import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canGenerateMediaInPlace, findAvailableGenerationGroupPosition } from "@/lib/canvas/canvas-generation-layout";
import { buildGenerationNodeTitle, canvasMediaTitleNumber, manualNodeTitle, nextCanvasMediaTitleNumber } from "@/lib/canvas/canvas-generation-title";
import { generationMediaTitlePrefix } from "@/lib/generation-asset-title";
import { nodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { nextCanvasVersionLabel } from "@/lib/canvas/canvas-layout";
import { buildAudioGenerationMetadata, buildVideoGenerationMetadata, generationReferenceUrls, isGenerationCanceled, resetGenerationTaskMetadata, runCanvasGenerationTaskToConsumer, videoDraftFinalResolutions } from "@/lib/canvas/canvas-project-generation";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { generationFailureMetadata } from "@/lib/generation-error";
import { mediaVersionFieldsBeforeReplace } from "@/lib/canvas/canvas-media-versions";
import { restoreVideoDraftAfterUpgradeFailure } from "@/lib/canvas/canvas-task-state";
import { producedModelCandidateForGeneration } from "@/lib/canvas/produced-model";
import { isDoubaoAudioConfig, isEvoLinkSeedAudioConfig } from "@/lib/audio-generation";
import { formatVideoResolutionLabel } from "@/lib/video-generation-options";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

import type { CanvasGenerationExecution } from "./canvas-generation-executor-types";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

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
    showError,
}: CanvasGenerationExecution) {
    const draftMode = generationConfig.videoDraftMode === true;
    const videoBatchCount = draftMode ? 1 : Math.max(1, Math.min(4, Math.floor(Number(sourceNode?.metadata?.videoCount) || 1)));
    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
    const sourceHasVideo = sourceNode?.type === CanvasNodeType.Video && Boolean(sourceNode.metadata?.content || sourceNode.metadata?.storageKey);
    const createDraftSibling = draftMode && sourceHasVideo;
    const reuseSourceNode = !createDraftSibling && canGenerateMediaInPlace(sourceNode, CanvasNodeType.Video);
    const isExistingVideoNode = sourceHasVideo && !reuseSourceNode;
    const videoId = reuseSourceNode ? nodeId : nanoid();
    const extraIds = Array.from({ length: Math.max(0, videoBatchCount - 1) }, () => nanoid());
    const targetIds = [videoId, ...extraIds];
    const versionRootId = isExistingVideoNode && sourceNode ? sourceNode.metadata?.versionOfNodeId || sourceNode.id : undefined;
    const parent = sourceNode?.position || { x: 0, y: 0 };
    const videoGenerationMetadata = buildVideoGenerationMetadata(sourceNode, generationContext, generationConfig);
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
            ? sourceNode!.position
            : {
                  x: reuseSourceNode ? parent.x : parent.x + (sourceNode?.width || spec.width) + 96,
                  y: parent.y + index * ((inPlace ? sourceNode!.height : spec.height) + 24),
              },
        width: inPlace ? sourceNode!.width : spec.width,
        height: inPlace ? sourceNode!.height : spec.height,
        metadata: {
            // 就地重生成不能继承旧任务的计时字段；媒体内容与提示词不在清理范围内。
            ...resetGenerationTaskMetadata(inPlace ? sourceNode?.metadata : undefined, NODE_STATUS_LOADING),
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
    targetIds.forEach((targetId) => startGenerationRequest(targetId, nodeId, nodeId, controller));
    const targets = [videoNode, ...extraNodes];
    const results = await Promise.allSettled(
        targets.map((target) =>
            runCanvasGenerationTaskToConsumer(
                {
                    projectId,
                    nodeId: target.id,
                    ...retryContext,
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
                        resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                        resolvedCharacterVoices: generationContext.resolvedCharacterVoices,
                        promptTemplateOperation: sourceNode?.metadata?.promptTemplateOperation,
                        promptTemplateVariables: sourceNode?.metadata?.promptTemplateVariables,
                        ...videoGenerationMetadata,
                        ...styleMetadata,
                        ...skillMetadata,
                    },
                },
                {
                    bindTask: (task) => bindGenerationTask(target.id, task),
                    consumeTask: (task) => applyGenerationTaskResult(target.id, task),
                },
            ).finally(() => finishGenerationRequest(target.id, controller)),
        ),
    );
    const failed = results.flatMap((result, index) => (result.status === "rejected" ? [{ targetId: targets[index].id, reason: result.reason }] : []));
    if (!failed.length) return;
    const canceled = failed.find((item) => isGenerationCanceled(item.reason));
    if (canceled || failed.length === targets.length) throw (canceled ?? failed[0]).reason;
    const firstFailure = generationFailureMetadata(failed[0].reason, prompt);
    showError(firstFailure.errorDetails);
    const failureByTarget = new Map(failed.map((item) => [item.targetId, generationFailureMetadata(item.reason, prompt)]));
    setNodes((current) =>
        current.map((node) => {
            const failure = failureByTarget.get(node.id);
            return failure ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, ...failure } } : node;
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
    }: Pick<CanvasGenerationExecution, "nodeId" | "generationConfig" | "sourceNode" | "controller" | "projectId" | "taskContext" | "setNodes" | "bindGenerationTask" | "applyGenerationTaskResult" | "showError">,
    draftSourceTaskId: string,
    resolution: string,
) {
    const label = formatVideoResolutionLabel(resolution);
    if (!videoDraftFinalResolutions(generationConfig, generationConfig.model).includes(resolution)) throw new Error(`当前渠道未开放 ${label} 成片`);
    const upgradeConfig = { ...generationConfig, vquality: resolution, videoDraftMode: false };
    let submitted = false;
    try {
        await runCanvasGenerationTaskToConsumer(
            {
                projectId,
                nodeId,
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
                },
            },
            {
                bindTask: (task) => {
                    if (!submitted) {
                        submitted = true;
                        setNodes((current) =>
                            current.map((node) =>
                                node.id === nodeId
                                    ? { ...node, metadata: { ...node.metadata, videoDraftStage: "final_generating", videoDraftError: undefined, vquality: resolution } }
                                    : node,
                            ),
                        );
                    }
                    bindGenerationTask(nodeId, task);
                },
                consumeTask: (task) => applyGenerationTaskResult(nodeId, task),
            },
        );
    } catch (error) {
        const canceled = controller.signal.aborted || (error instanceof Error && error.name === "AbortError");
        const details = error instanceof Error ? error.message : `${label} 成片生成失败`;
        if (!canceled) showError(details);
        setNodes((current) =>
            current.map((node) => {
                if (node.id !== nodeId || !node.metadata) return node;
                const { videoDraftStage, taskStatus } = node.metadata;
                const failedUpgrade = videoDraftStage === "final_generating" && (taskStatus === "failed" || taskStatus === "cancelled");
                return failedUpgrade || (videoDraftStage === "draft_ready" && !canceled) ? { ...node, metadata: restoreVideoDraftAfterUpgradeFailure(node.metadata, details) } : node;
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

    startGenerationRequest(audioId, nodeId, nodeId, controller);
    try {
        await runCanvasGenerationTaskToConsumer(
            {
                projectId,
                nodeId: audioId,
                ...retryContext,
                mode: "audio",
                prompt: doubaoAudioPrompt(generationConfig, effectivePrompt, generationContext.referenceAudios.length, generationContext.referenceImages.length),
                config: generationConfig,
                referenceImages: generationContext.referenceImages,
                referenceAudios: generationContext.referenceAudios,
                signal: controller.signal,
                metadata: {
                    assetTitle: audioNode.title,
                    sourceNodeId: nodeId,
                    ...taskContext,
                    ...(sourceNode?.metadata?.audioVoiceBindings?.length ? { audioVoiceBindings: sourceNode.metadata.audioVoiceBindings } : {}),
                    resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                    resolvedCharacterVoiceKey: generationContext.resolvedCharacterVoices[0]?.voiceKey,
                    ...skillMetadata,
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
