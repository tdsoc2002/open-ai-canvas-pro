import { translate } from "@/i18n";

import { canvasOrderMetadata } from "@/lib/canvas/team-shot";
import { hasSkillLibraryAccess } from "@/lib/skill-access";
import { useCallback, type Dispatch, type SetStateAction } from "react";
import { App } from "antd";

import { buildNodeGenerationContext, hydrateNodeGenerationContext } from "@/components/canvas/canvas-node-generation";
import { nodeGenerationPrompt } from "@/lib/canvas/generation-contract";
import { imageLayerProviderMetadata, layerDecompositionConfig, supportsExperimentalLayerExtraction, supportsLayerDecomposition } from "@/lib/canvas/canvas-image-layers";
import { imageLayerOutputSize, imageLayerRemovalPrompt } from "@/lib/canvas/canvas-image-layer-plan";
import { extractImageLayerFromSource } from "@/services/canvas-image-layer-source";
import { buildSourceImageLayerNodeResult } from "@/lib/canvas/canvas-generation-task-sync";
import { isCanvasGenerationDurableAckError, prepareCanvasMediaNodeAsset } from "@/services/canvas-generation-consumer";
import { runGenerationConsumer } from "@/services/generation-consumer-lifecycle";
import { commitCanvasGenerationResult } from "@/lib/canvas/canvas-generation-result";
import { resolveImageRequestSize } from "@/services/api/image-validation";
import { producedModelCandidateForGeneration } from "@/lib/canvas/produced-model";
import { mediaVersionFieldsBeforeReplace } from "@/lib/canvas/canvas-media-versions";
import { markCanvasDeliveryFailure, unconfirmedCanvasOperationId } from "@/lib/canvas/canvas-task-state";
import { prepareCanvasMediaDelivery, runBoundCanvasTask } from "./canvas-generation-delivery";
import { canvasAudioGenerationInput, resolveVideoGenerationNodeSize } from "./canvas-media-generation-executors";
import type { CanvasNodeGenerationMode } from "@/components/canvas/canvas-node-prompt-panel";
import { canvasVideoReferenceSize, videoNodeSizeFromDimensions } from "@/lib/canvas/canvas-node-size";
import { buildEmotionImageArtifacts, emotionGenerationSizeFor, emotionProviderMask, normalizeEmotionPromptForProvider, resolveEmotionEditPlan, supportsEmotionEdit } from "@/lib/canvas/canvas-emotion";
import {
    buildAudioGenerationMetadata,
    buildGenerationConfig,
    buildImageGenerationMetadata,
    buildVideoGenerationMetadata,
    createGenerationRetryContext,
    generationReferenceUrls,
    isGenerationCanceled,
    canvasImageReferenceLimitError,
    resetGenerationTaskMetadata,
    resolveMetadataReferences,
    resolveStoredReferenceImages,
    runBackendCanvasGenerationTask,
    runCanvasGenerationTaskToConsumer,
    sourceNodeReferenceImages,
    supportsVideoReferenceAudio,
} from "@/lib/canvas/canvas-project-generation";
import { canvasGenerationInputPrompt } from "@/lib/canvas/canvas-generation-input-prompt";
import { resolveCanvasStyleExecution } from "@/lib/canvas/canvas-style-execution";
import { generationErrorMessage, generationFailureMetadata, isCanvasSyncPendingGenerationError, isTaskSubmissionOutcomeUncertain, unchangedModeratedPrompt } from "@/lib/generation-error";
import { modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { modelCompatibilityError } from "@/lib/model-selection";
import { videoEnhanceTaskInput } from "@/lib/canvas/canvas-video-enhance";
import { fixedVideoProcessingTaskInput, videoProcessingSourceReference } from "@/lib/canvas/canvas-video-processing";
import { navigateToSettings } from "@/lib/settings-navigation";
import type { Skill } from "@/services/api/skills";
import { skillRuntime, type SkillRuntimeMetadata } from "@/services/skill-runtime";
import { queryGenerationTask, recoverGenerationTaskMedia, waitForGenerationTask, type GenerationTask } from "@/services/api/task-center";
import { resolveImageUrl } from "@/services/image-storage";
import { loadPromptMentionedAssets, recheckCanvasSubmission, refreshCanvasAfterAgent } from "@/services/user-data-sync";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import type { Asset } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type CanvasNodeMetadata, type CanvasNodeTypeId } from "@/types/canvas";

type UseCanvasGenerationRetryOptions = {
    projectId: string;
    domainProjectId?: string;
    addedSkills: Skill[];
    assets: Asset[];
    nodesRef: { current: CanvasNodeData[] };
    connectionsRef: { current: CanvasConnection[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setRunningNodeId: Dispatch<SetStateAction<string | null>>;
    startGenerationRequest: (targetNodeId: string, originNodeId: string, runningId?: string, controller?: AbortController) => AbortController;
    finishGenerationRequest: (targetNodeId: string, controller: AbortController) => void;
    bindGenerationTask: (targetNodeId: string, task: GenerationTask) => void;
    applyGenerationTaskResult: (targetNodeId: string, task: GenerationTask) => Promise<void>;
    processImageUpscale: (source: CanvasNodeData, params: NonNullable<CanvasNodeMetadata["imageUpscale"]>, retryNode: CanvasNodeData) => Promise<void>;
};

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;

export function useCanvasGenerationRetry({
    projectId,
    domainProjectId,
    addedSkills,
    assets,
    nodesRef,
    connectionsRef,
    setNodes,
    setRunningNodeId,
    startGenerationRequest,
    finishGenerationRequest,
    bindGenerationTask,
    applyGenerationTaskResult,
    processImageUpscale,
}: UseCanvasGenerationRetryOptions) {
    const { message } = App.useApp();
    const effectiveConfig = useEffectiveConfig();
    const isAiConfigReady = useConfigStore((state) => state.isAiConfigReady);

    return useCallback(
        async (node: CanvasNodeData) => {
            const notifyRetryError = (error: unknown, details: string) => {
                if (isCanvasSyncPendingGenerationError(error)) message.warning(details);
                else message.error(details);
            };
            const pendingOperationId = unconfirmedCanvasOperationId(node.metadata);
            if (node.metadata?.taskStage === "submission_unknown" && !pendingOperationId) {
                message.warning("上次提交结果待确认，请先在任务详情核对");
                return;
            }
            if (pendingOperationId) {
                try {
                    if (await recheckCanvasSubmission(projectId, node.id, pendingOperationId)) return;
                    setNodes((current) =>
                        current.map((item) =>
                            item.id === node.id && unconfirmedCanvasOperationId(item.metadata) === pendingOperationId
                                ? { ...item, metadata: { ...item.metadata, status: "error", taskStage: "submission_not_found", errorDetails: "云端尚未绑定任务，可使用原提交标识重新提交" } }
                                : item,
                        ),
                    );
                } catch (error) {
                    if (!isGenerationCanceled(error)) notifyRetryError(error, error instanceof Error ? error.message : translate("canvasPage.retry.cannotVerifyTask"));
                }
                return;
            }
            if (node.metadata?.experimentalLayerPlan) {
                const complete = node.metadata.experimentalLayerPlan.requests.every((request) => {
                    const child = nodesRef.current.find((item) => item.id === request.nodeId);
                    return child?.metadata?.status === "success" && Boolean(child.metadata.content);
                });
                if (!complete) {
                    message.info(translate("canvasPage.retry.expandLayerGroup"));
                    return;
                }
                setNodes((current) =>
                    current.map((item) =>
                        item.id === node.id && item.metadata?.experimentalLayerPlan
                            ? { ...item, metadata: { ...item.metadata, status: "loading", errorDetails: undefined, experimentalLayerPlan: { ...item.metadata.experimentalLayerPlan, errorSignature: undefined, composedSignature: undefined } } }
                            : item,
                    ),
                );
                return;
            }
            // Canvas caches may predate the failure. Consult the original task
            // before deciding to submit another paid generation.
            let sourceTask: GenerationTask | undefined;
            const localExtraction = node.metadata?.layerExtraction;
            if (localExtraction?.strategy && localExtraction.strategy.method !== "generate") {
                if (!localExtraction.source || !localExtraction.canvas) {
                    message.error(translate("canvasPage.retry.layerSourceLost"));
                    return;
                }
                const controller = startGenerationRequest(node.id, localExtraction.sourceNodeId, node.id);
                setRunningNodeId(node.id);
                setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: "loading", errorDetails: undefined } } : item)));
                try {
                    await runGenerationConsumer(controller.signal, async (signal) => {
                        const image = await extractImageLayerFromSource(localExtraction.source!, localExtraction.strategy!, localExtraction.canvas!);
                        const result = await buildSourceImageLayerNodeResult(node, image, signal);
                        const completed = await prepareCanvasMediaNodeAsset(projectId, result, signal);
                        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
                        if (!nodesRef.current.some((item) => item.id === node.id)) return;
                        setNodes((current) => commitCanvasGenerationResult(current, node, completed, node.metadata?.taskId || ""));
                    });
                } catch (error) {
                    if (controller.signal.aborted || isGenerationCanceled(error)) return;
                    const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : translate("canvasPage.retry.sourceExtractFailed");
                    if (!controller.signal.aborted) notifyRetryError(error, details);
                    setNodes((current) =>
                        current.map((item) => {
                            if (item.id !== node.id || item.metadata?.taskId !== node.metadata?.taskId) return item;
                            const uncertain = !item.metadata?.taskId && isTaskSubmissionOutcomeUncertain(error);
                            const submissionFailed = !item.metadata?.taskId && !uncertain && item.metadata?.taskStage !== "submission_unknown";
                            return {
                                ...item,
                                metadata: { ...item.metadata, status: "error", ...(uncertain ? { taskStage: "submission_unknown", submissionFailed: undefined } : {}), ...(submissionFailed ? { submissionFailed: true } : {}), errorDetails: details },
                            };
                        }),
                    );
                } finally {
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                }
                return;
            }
            if (node.metadata?.serverDelivery && !node.metadata.taskId && !node.metadata.submissionFailed && node.metadata.taskStage !== "submission_not_found") {
                try {
                    await refreshCanvasAfterAgent(projectId, "sync");
                    const live = nodesRef.current.find((item) => item.id === node.id);
                    if (!live || live.metadata?.taskClientOperationId !== node.metadata.taskClientOperationId || live.metadata?.status === "success") return;
                    node = live;
                } catch (error) {
                    const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : translate("canvasPage.retry.cannotVerifyTask");
                    notifyRetryError(error, details);
                    return;
                }
            }
            if (node.metadata?.taskId) {
                try {
                    sourceTask = await queryGenerationTask(node.metadata.taskId);
                } catch (error) {
                    const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : translate("canvasPage.retry.cannotVerifyTask");
                    notifyRetryError(error, details);
                    return;
                }
            }
            if (
                (node.metadata?.layerDecomposition || node.metadata?.layerExtraction) &&
                sourceTask?.status === "succeeded" &&
                node.metadata?.layerExtraction?.rejectedTaskId !== sourceTask.id &&
                node.metadata?.layerExtraction?.phase !== "background-removal-required"
            ) {
                try {
                    await applyGenerationTaskResult(node.id, sourceTask);
                } catch (error) {
                    message.error(error instanceof Error ? error.message : translate("canvasPage.retry.layerRestoreFailed"));
                }
                return;
            }
            if (node.metadata?.layerExtraction) {
                const extraction = node.metadata.layerExtraction;
                const removing = extraction.phase === "background-removal-required" || extraction.phase === "remove-background";
                const source = removing ? node : nodesRef.current.find((item) => item.id === extraction.sourceNodeId);
                if ((!source?.metadata?.content && (removing || !extraction.source)) || !extraction.canvas) {
                    message.error(translate("canvasPage.retry.layerCanvasLost"));
                    return;
                }
                const model = removing ? extraction.backgroundRemovalModel || node.metadata.model : node.metadata.model;
                if (!model) {
                    message.error(translate("canvasPage.retry.layerNoModel"));
                    return;
                }
                const config = layerDecompositionConfig(buildGenerationConfig(effectiveConfig, node, "image"), model, { size: imageLayerOutputSize(effectiveConfig, model, extraction.canvas) });
                config.transparentBackground = extraction.index > 0 ? "true" : "false";
                if (!config.size || !supportsExperimentalLayerExtraction(config, model) || !isAiConfigReady(config, model)) {
                    message.error(translate("canvasPage.retry.layerModelUnsupported"));
                    return;
                }
                try {
                    const profile = modelCapabilityConfigFor(config, model).image;
                    if (profile) config.size = resolveImageRequestSize(profile, config.quality, config.size)?.value || "auto";
                } catch (error) {
                    message.error(error instanceof Error ? error.message : translate("canvasPage.retry.invalidModelSize"));
                    return;
                }
                const parent = nodesRef.current.find((item) => item.id === extraction.groupId);
                const target = parent?.metadata?.experimentalLayerPlan?.requests.find((request) => request.nodeId === node.id)?.target || node.title;
                const prompt = removing ? imageLayerRemovalPrompt(target) : nodeGenerationPrompt(node);
                const reference =
                    !removing && extraction.source
                        ? { id: extraction.sourceNodeId, name: "原图", type: extraction.source.mimeType || "image/png", ...extraction.source }
                        : { id: source!.id, name: `${source!.title || "图层"}.png`, type: source!.metadata!.mimeType || "image/png", dataUrl: source!.metadata!.content!, storageKey: source!.metadata!.storageKey };
                const controller = startGenerationRequest(node.id, extraction.sourceNodeId, node.id);
                setRunningNodeId(node.id);
                let retryTaskId = node.metadata?.taskId;
                try {
                    if (sourceTask && (sourceTask.status === "queued" || sourceTask.status === "running")) {
                        bindGenerationTask(node.id, sourceTask);
                        const completed = await waitForGenerationTask(sourceTask.id, { initialTask: sourceTask, signal: controller.signal, timeoutMs: 25 * 60_000, onTaskUpdate: (task) => bindGenerationTask(node.id, task) });
                        await applyGenerationTaskResult(node.id, completed);
                        return;
                    }
                    retryTaskId = undefined;
                    setNodes((current) =>
                        current.map((item) =>
                            item.id === node.id
                                ? {
                                      ...item,
                                      metadata: {
                                          ...item.metadata,
                                          ...buildImageGenerationMetadata("edit", config, 1, [reference]),
                                          prompt,
                                          status: "loading",
                                          errorDetails: undefined,
                                          taskId: undefined,
                                          layerExtraction: { ...extraction, phase: removing ? "remove-background" : "extract", rejectedTaskId: undefined },
                                      },
                                  }
                                : item,
                        ),
                    );
                    const retryContext = sourceTask ? await createGenerationRetryContext(sourceTask.id, node.metadata.attemptGroupId) : { clientOperationId: node.metadata.taskClientOperationId };
                    await runBoundCanvasTask(
                        { projectId, nodesRef, connectionsRef, setNodes },
                        {
                            projectId,
                            nodeId: node.id,
                            mode: "image",
                            prompt,
                            config,
                            referenceImages: [reference],
                            signal: controller.signal,
                            ...retryContext,
                            metadata: { retry: true, sourceNodeId: extraction.sourceNodeId, edit: removing ? "layer-background-removal" : "layer-extraction", ...imageLayerProviderMetadata(config, extraction.index) },
                        },
                        {
                            bindTask: (task) => {
                                retryTaskId = task.id;
                                bindGenerationTask(node.id, task);
                            },
                            consumeTask: (task) => applyGenerationTaskResult(node.id, task),
                        },
                    );
                    // 刷新后的手动恢复一次只发起一项付费调用，后续去背景由用户继续。
                    setNodes((current) =>
                        current.map((item) =>
                            item.id === node.id && item.metadata?.layerExtraction?.phase === "background-removal-required"
                                ? { ...item, metadata: { ...item.metadata, status: "error", errorDetails: translate("canvasPage.retry.needsBackgroundRemoval") } }
                                : item,
                        ),
                    );
                } catch (error) {
                    if (controller.signal.aborted || isGenerationCanceled(error)) return;
                    const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : translate("canvasPage.retry.layerRetryFailed");
                    notifyRetryError(error, details);
                    if (!isCanvasGenerationDurableAckError(error))
                        setNodes((current) =>
                            current.map((item) => {
                                if (item.id !== node.id || item.metadata?.taskId !== retryTaskId) return item;
                                const uncertain = !item.metadata?.taskId && isTaskSubmissionOutcomeUncertain(error);
                                const submissionFailed = !item.metadata?.taskId && !uncertain && item.metadata?.taskStage !== "submission_unknown";
                                return {
                                    ...item,
                                    metadata: {
                                        ...item.metadata,
                                        status: "error",
                                        ...(uncertain ? { taskStage: "submission_unknown", submissionFailed: undefined } : {}),
                                        ...(submissionFailed ? { submissionFailed: true } : {}),
                                        errorDetails: details,
                                        layerExtraction: { ...item.metadata!.layerExtraction!, rejectedTaskId: item.metadata?.taskId },
                                    },
                                };
                            }),
                        );
                } finally {
                    finishGenerationRequest(node.id, controller);
                }
                return;
            }
            if (sourceTask && sourceTask.status !== "cancelled" && (sourceTask.mediaStage || (sourceTask.serverDelivery && sourceTask.status !== "failed"))) {
                const controller = startGenerationRequest(node.id, node.id, node.id);
                try {
                    const initialTask = sourceTask.status === "failed" ? await recoverGenerationTaskMedia(sourceTask.id) : sourceTask;
                    if (controller.signal.aborted) return;
                    bindGenerationTask(node.id, initialTask);
                    const completed = await waitForGenerationTask(initialTask.id, {
                        initialTask,
                        signal: controller.signal,
                        timeoutMs: 25 * 60_000,
                        onTaskUpdate: (task) => bindGenerationTask(node.id, task),
                    });
                    await applyGenerationTaskResult(node.id, completed);
                } catch (error) {
                    if (!controller.signal.aborted) message.error(error instanceof Error ? error.message : translate("canvasPage.retry.restoreSaveFailed"));
                } finally {
                    finishGenerationRequest(node.id, controller);
                }
                return;
            }
            if (node.metadata?.imageUpscale) {
                const params = node.metadata.imageUpscale;
                const source = nodesRef.current.find((item) => item.id === params.sourceNodeId);
                if (source) await processImageUpscale(source, params, node);
                else message.error("找不到 AI 超分的源图片");
                return;
            }
            // 处理节点按保存的参数重建请求，不能落入普通视频生成。
            const videoEnhance = node.metadata?.videoEnhance;
            const videoDepth = node.metadata?.videoDepth;
            const videoSubtitleErase = node.metadata?.videoSubtitleErase;
            const videoProcessing = videoSubtitleErase
                ? ({ operation: "erase_subtitles", params: videoSubtitleErase } as const)
                : videoDepth
                  ? ({ operation: "depth", params: videoDepth } as const)
                  : videoEnhance
                    ? ({ operation: "enhance", params: videoEnhance } as const)
                    : null;
            if (videoProcessing) {
                const { operation, params } = videoProcessing;
                const sourceVideoNode = nodesRef.current.find((item) => item.id === params.sourceNodeId);
                if (!sourceVideoNode || (!sourceVideoNode.metadata?.storageKey && !sourceVideoNode.metadata?.content)) {
                    message.error(translate(operation === "enhance" ? "canvasPage.retry.enhanceSourceMissing" : "canvasPage.retry.depthSourceMissing"));
                    return;
                }
                const retryContext = node.metadata?.taskId ? await createGenerationRetryContext(node.metadata.taskId, node.metadata.attemptGroupId) : { clientOperationId: node.metadata?.taskClientOperationId };
                const controller = startGenerationRequest(node.id, sourceVideoNode.id, node.id);
                const source = videoProcessingSourceReference(sourceVideoNode);
                const retrySize = videoNodeSizeFromDimensions(source.width, source.height) || canvasVideoReferenceSize(sourceVideoNode);
                setRunningNodeId(node.id);
                setNodes((current) =>
                    current.map((item) => {
                        if (item.id !== node.id) return item;
                        const pinned = Boolean(item.metadata?.manualSize || item.metadata?.freeResize || item.metadata?.locked);
                        return {
                            ...item,
                            ...(!pinned && retrySize
                                ? {
                                      width: retrySize.width,
                                      height: retrySize.height,
                                      position: { x: item.position.x + item.width / 2 - retrySize.width / 2, y: item.position.y + item.height / 2 - retrySize.height / 2 },
                                  }
                                : {}),
                            metadata: { ...resetGenerationTaskMetadata(item.metadata, "loading"), errorDetails: undefined },
                        };
                    }),
                );
                let retryTaskId: string | undefined;
                try {
                    const inputOptions = { config: effectiveConfig, source, sourceNodeId: sourceVideoNode.id, projectId, nodeId: node.id, signal: controller.signal };
                    const input = operation === "enhance" ? videoEnhanceTaskInput({ ...inputOptions, params }) : fixedVideoProcessingTaskInput({ ...inputOptions, operation, params });
                    await runBoundCanvasTask(
                        { projectId, nodesRef, connectionsRef, setNodes },
                        { ...input, ...retryContext },
                        {
                            bindTask: (task) => {
                                retryTaskId = task.id;
                                bindGenerationTask(node.id, task);
                            },
                            consumeTask: (task) => applyGenerationTaskResult(node.id, task),
                        },
                    );
                } catch (error) {
                    if (controller.signal.aborted || isGenerationCanceled(error)) return;
                    const failure = { enhance: "canvasPage.retry.enhanceFailed", depth: "canvasPage.retry.depthFailed", erase_subtitles: "canvasPage.retry.subtitleEraseFailed" } as const;
                    const details = isCanvasSyncPendingGenerationError(error) ? generationErrorMessage(error) : error instanceof Error ? error.message : translate(failure[operation]);
                    notifyRetryError(error, details);
                    if (!isCanvasGenerationDurableAckError(error))
                        setNodes((current) =>
                            current.map((item) => {
                                if (item.id !== node.id || (retryTaskId && item.metadata?.taskId !== retryTaskId)) return item;
                                const uncertain = !item.metadata?.taskId && isTaskSubmissionOutcomeUncertain(error);
                                const submissionFailed = !item.metadata?.taskId && !uncertain && item.metadata?.taskStage !== "submission_unknown";
                                return {
                                    ...item,
                                    metadata: { ...item.metadata, status: "error", ...(uncertain ? { taskStage: "submission_unknown", submissionFailed: undefined } : {}), ...(submissionFailed ? { submissionFailed: true } : {}), errorDetails: details },
                                };
                            }),
                        );
                } finally {
                    finishGenerationRequest(node.id, controller);
                    setRunningNodeId((current) => (current === node.id ? null : current));
                }
                return;
            }
            const retryMode = retryModeForNode(node.type);
            if (!retryMode) {
                message.warning(translate("canvasPage.retry.notRetryable"));
                return;
            }
            const sourceNode = node;
            const batchRoot = node.metadata?.batchRootId ? nodesRef.current.find((item) => item.id === node.metadata?.batchRootId) : null;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? { ...batchRoot?.metadata, ...node.metadata } : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const sourceGenerationConfig = buildGenerationConfig(effectiveConfig, sourceNode, retryMode);
            let generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...sourceGenerationConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model || sourceGenerationConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality || sourceGenerationConfig.quality,
                          size: savedImageMetadata.size || effectiveConfig.size || sourceGenerationConfig.size,
                          transparentBackground: (savedImageMetadata.transparentBackground || effectiveConfig.transparentBackground || sourceGenerationConfig.transparentBackground) === "true" ? "true" : "false",
                          count: "1",
                      }
                    : { ...sourceGenerationConfig, count: "1" };
            if (node.metadata?.layerDecomposition) generationConfig = layerDecompositionConfig(generationConfig, generationConfig.model);
            if (node.metadata?.layerDecomposition && !supportsLayerDecomposition(generationConfig, generationConfig.model)) {
                message.error(translate("canvasPage.retry.layerProtocolMissing"));
                return;
            }
            if (!isAiConfigReady(generationConfig, generationConfig.model)) {
                navigateToSettings({ continueCreation: true });
                return;
            }

            const retryPromptSource = nodeGenerationPrompt(node);
            const retryContextPrompt = canvasGenerationInputPrompt(sourceNode, retryMode, retryPromptSource);
            if (unchangedModeratedPrompt(node.metadata, retryPromptSource)) {
                message.warning(translate("canvasPage.retry.promptRejected"));
                return;
            }
            let rawContext: Awaited<ReturnType<typeof hydrateNodeGenerationContext>> | null;
            try {
                const promptOnly = retryMode === "video";
                const contextAssets = await loadPromptMentionedAssets(retryContextPrompt);
                const videoProfile = retryMode === "video" ? modelCapabilityConfigFor(generationConfig, generationConfig.model).video : undefined;
                const baseContext = buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, retryContextPrompt, contextAssets, promptOnly, videoProfile);
                if (retryMode === "audio") {
                    const issue = modelCompatibilityError(generationConfig, generationConfig.model, { capability: retryMode, input: { ...baseContext, characterCount: baseContext.characterReferences.length } });
                    if (issue) throw new Error(translate("canvasPage.generation.modelIncompatible", { error: issue }));
                }
                rawContext =
                    hasSavedImageMetadata && !baseContext.characterReferences.length
                        ? null
                        : await hydrateNodeGenerationContext(baseContext, projectId, domainProjectId, retryMode, retryMode === "video" && supportsVideoReferenceAudio(generationConfig), !promptOnly, undefined, false);
            } catch (error) {
                const failure = generationFailureMetadata(error, retryPromptSource);
                notifyRetryError(error, failure.errorDetails);
                setNodes((current) =>
                    current.map((item) => {
                        if (item.id !== node.id) return item;
                        const submissionFailed = !item.metadata?.taskId && item.metadata?.taskStage !== "submission_unknown";
                        return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...(submissionFailed ? { submissionFailed: true } : {}), ...failure } };
                    }),
                );
                return;
            }
            let skillMetadata: SkillRuntimeMetadata = hasSkillLibraryAccess()
                ? {
                      skillIds: node.metadata?.skillIds || [],
                      skillVersions: node.metadata?.skillVersions || [],
                      skillFiles: node.metadata?.skillFiles || [],
                  }
                : {};
            let context = rawContext;
            if (rawContext) {
                try {
                    const skillExecution = await skillRuntime.prepare({ profile: "canvas", prompt: rawContext.prompt, skills: addedSkills });
                    context = { ...rawContext, prompt: skillExecution.prompt };
                    skillMetadata = skillExecution.metadata;
                } catch (error) {
                    message.error(error instanceof Error ? error.message : translate("canvasPage.generation.skillContextFailed"));
                    return;
                }
            }
            const prompt = (context?.characterReferences.length ? context.prompt : savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt && !generationConfig.videoDraftMode) {
                message.warning(translate("canvasPage.retry.promptMissing"));
                return;
            }
            let mediaPrompt = prompt;
            let styleMetadata = {};
            if (node.type === CanvasNodeType.Image) {
                try {
                    const runtime = resolveCanvasStyleExecution(nodesRef.current, sourceNode, prompt, generationConfig, "image");
                    if (runtime) {
                        mediaPrompt = runtime.prompt;
                        styleMetadata = { styleProfileJson: runtime.profileJson, styleExecutionPlan: runtime.plan };
                    }
                } catch (error) {
                    message.error(error instanceof Error ? error.message : translate("canvasPage.retry.styleIncompatible"));
                    return;
                }
            }
            if (retryMode === "audio" && context?.characterReferences.length) {
                if (context.characterReferences.length !== 1) {
                    message.error(translate("canvasPage.generation.voiceOneCharacter"));
                    return;
                }
                const voice = context.resolvedCharacterVoices[0];
                if (!voice) {
                    message.error(translate("canvasPage.retry.voiceNotBound"));
                    return;
                }
                generationConfig = { ...generationConfig, audioVoice: voice.voiceKey, audioInstructions: [voice.instructions, generationConfig.audioInstructions].filter(Boolean).join("；") };
            }
            const generationType = savedImageMetadata?.generationType;
            const isEmotionRetry = Boolean(node.metadata?.emotionEdit);
            if (isEmotionRetry && !supportsEmotionEdit(modelCapabilityConfigFor(generationConfig, generationConfig.model).image!.references)) {
                message.error(translate("canvasPage.retry.expressionNeedsReferenceImages"));
                return;
            }
            const useReferenceImages = isEmotionRetry ? false : context?.characterReferences.length ? true : generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages = isEmotionRetry
                ? []
                : hasSavedImageMetadata && savedImageMetadata && !context?.characterReferences.length
                  ? await resolveMetadataReferences(savedImageMetadata)
                  : useReferenceImages
                    ? context?.referenceImages.length
                        ? context.referenceImages
                        : sourceNodeReferenceImages(batchRoot || sourceNode)
                    : [];
            if (useReferenceImages && !retryReferenceImages) {
                markMissingReferences(node.id, setNodes);
                message.error(translate("canvasPage.retry.referenceLost"));
                return;
            }
            const retryImages = retryReferenceImages || [];
            if (retryMode === "image") {
                const referenceLimitError = canvasImageReferenceLimitError(generationConfig, retryImages);
                if (referenceLimitError) {
                    message.error(referenceLimitError);
                    return;
                }
            }
            const storedVideoImages = node.type === CanvasNodeType.Video && !node.metadata?.videoReferenceMode && !context?.referenceImages.length ? await resolveStoredReferenceImages(node.metadata?.references) : [];
            if (storedVideoImages === null) {
                markMissingReferences(node.id, setNodes);
                message.error(translate("canvasPage.retry.referenceLost"));
                return;
            }
            const videoReferenceImages = context?.referenceImages.length ? context.referenceImages : storedVideoImages;
            const videoContext =
                node.type === CanvasNodeType.Video
                    ? {
                          prompt,
                          referenceImages: videoReferenceImages,
                          referenceVideos: context?.referenceVideos || [],
                          referenceAudios: context?.referenceAudios || [],
                          textCount: context?.textCount || 0,
                          imageCount: videoReferenceImages.length,
                          videoCount: context?.referenceVideos.length || 0,
                          audioCount: context?.referenceAudios.length || 0,
                      }
                    : undefined;

            const retryContext = node.metadata?.taskId ? await createGenerationRetryContext(node.metadata.taskId, node.metadata.attemptGroupId) : undefined;
            const currentNode = nodesRef.current.find((item) => item.id === node.id);
            if (!currentNode || currentNode.metadata?.taskId !== node.metadata?.taskId || currentNode.metadata?.taskClientOperationId !== node.metadata?.taskClientOperationId || currentNode.metadata?.status === "success") return;
            const serverDelivery = !node.metadata?.isBatchRoot && (!node.metadata?.videoDraftStage || generationConfig.videoDraftMode);
            let operationId: string | undefined;
            setRunningNodeId(node.id);
            // 新尝试必须清掉上一次的任务字段，否则卡片会沿用旧 taskCreatedAt 继续计时。
            setNodes((current) =>
                current.map((item) =>
                    item.id === node.id
                        ? {
                              ...item,
                              metadata: {
                                  ...resetGenerationTaskMetadata(item.metadata, NODE_STATUS_LOADING),
                                  ...(serverDelivery ? mediaVersionFieldsBeforeReplace(item) : {}),
                                  taskCreatedAt: new Date().toISOString(),
                                  errorDetails: undefined,
                                  generationErrorCode: undefined,
                                  resourceReloadAvailable: undefined,
                                  failedPromptFingerprint: undefined,
                              },
                          }
                        : item,
                ),
            );
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id);
            const runAndConsumeRetry = async (input: Parameters<typeof runBackendCanvasGenerationTask>[0]) => {
                if (serverDelivery) {
                    const retryId = retryContext?.clientOperationId || (node.metadata?.serverDelivery ? node.metadata.taskClientOperationId : undefined);
                    [operationId] = await prepareCanvasMediaDelivery({ projectId, nodesRef, connectionsRef, setNodes }, [node.id], retryId);
                }
                await runCanvasGenerationTaskToConsumer(
                    {
                        ...input,
                        ...retryContext,
                        ...(operationId ? { clientOperationId: operationId } : {}),
                        metadata: { ...input.metadata, ...canvasOrderMetadata(sourceNode, nodesRef.current, connectionsRef.current), ...(serverDelivery ? { serverDelivery: true } : {}) },
                    },
                    {
                        bindTask: (task) => bindGenerationTask(node.id, task),
                        consumeTask: (task) => applyGenerationTaskResult(node.id, task),
                    },
                );
            };

            try {
                if (node.type === CanvasNodeType.Text) {
                    if (!context) return;
                    await runAndConsumeRetry({
                        projectId,
                        nodeId: node.id,
                        mode: "text",
                        prompt,
                        config: generationConfig,
                        referenceImages: context.referenceImages,
                        referenceVideos: context.referenceVideos,
                        signal: controller.signal,
                        metadata: { retry: true, sourceNodeId: sourceNode.id, resolvedCharacterVersions: context.resolvedCharacterVersions },
                    });
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    const videoGenerationMetadata = buildVideoGenerationMetadata(node, videoContext, generationConfig);
                    const resolvedVideoSize = resolveVideoGenerationNodeSize(node, nodesRef.current, generationConfig, videoContext, videoGenerationMetadata);
                    setNodes((current) =>
                        current.map((item) => {
                            if (item.id !== node.id) return item;
                            const pinned = Boolean(item.metadata?.manualSize || item.metadata?.freeResize || item.metadata?.locked);
                            return {
                                ...item,
                                ...(!pinned && resolvedVideoSize
                                    ? {
                                          width: resolvedVideoSize.width,
                                          height: resolvedVideoSize.height,
                                          position: { x: item.position.x + item.width / 2 - resolvedVideoSize.width / 2, y: item.position.y + item.height / 2 - resolvedVideoSize.height / 2 },
                                      }
                                    : {}),
                                metadata: {
                                    ...item.metadata,
                                    prompt: mediaPrompt,
                                    model: generationConfig.model,
                                    producedModelCandidate: producedModelCandidateForGeneration(generationConfig),
                                    size: generationConfig.size,
                                    seconds: generationConfig.videoSeconds,
                                    vquality: generationConfig.vquality,
                                    generateAudio: generationConfig.videoGenerateAudio,
                                    watermark: generationConfig.videoWatermark,
                                    ...videoGenerationMetadata,
                                    ...(generationConfig.videoDraftMode ? { videoDraftStage: "draft_generating" as const, videoDraftSourceTaskId: undefined, videoDraftResolution: undefined, videoDraftError: undefined } : {}),
                                    ...styleMetadata,
                                    ...skillMetadata,
                                    references: videoContext ? generationReferenceUrls(videoContext) : item.metadata?.references,
                                },
                            };
                        }),
                    );
                    await runAndConsumeRetry({
                        projectId,
                        nodeId: node.id,
                        mode: "video",
                        prompt: mediaPrompt,
                        config: generationConfig,
                        referenceImages: videoContext?.referenceImages || [],
                        referenceVideos: videoContext?.referenceVideos || [],
                        referenceAudios: videoContext?.referenceAudios || [],
                        signal: controller.signal,
                        metadata: {
                            retry: true,
                            sourceNodeId: sourceNode.id,
                            resolvedCharacterVersions: context?.resolvedCharacterVersions || [],
                            resolvedCharacterVoices: context?.resolvedCharacterVoices || [],
                            promptTemplateOperation: node.metadata?.promptTemplateOperation,
                            promptTemplateVariables: node.metadata?.promptTemplateVariables,
                            ...videoGenerationMetadata,
                            ...styleMetadata,
                            ...skillMetadata,
                        },
                    });
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    if (!context) return;
                    setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, prompt, ...buildAudioGenerationMetadata(generationConfig) } } : item)));
                    await runAndConsumeRetry({
                        projectId,
                        nodeId: node.id,
                        ...canvasAudioGenerationInput(generationConfig, prompt, context),
                        signal: controller.signal,
                        metadata: {
                            retry: true,
                            sourceNodeId: sourceNode.id,
                            ...(sourceNode.metadata?.audioVoiceBindings?.length ? { audioVoiceBindings: sourceNode.metadata.audioVoiceBindings } : {}),
                            resolvedCharacterVersions: context.resolvedCharacterVersions,
                            resolvedCharacterVoiceKey: context.resolvedCharacterVoices[0]?.voiceKey,
                        },
                    });
                    return;
                }

                const emotionEdit = node.metadata?.emotionEdit;
                if (emotionEdit) {
                    const emotionSource = nodesRef.current.find((item) => item.id === emotionEdit.sourceNodeId);
                    if (!emotionSource?.metadata?.content) throw new Error(translate("canvasPage.retry.emotionSourceDeleted"));
                    const sourceDataUrl = await resolveImageUrl(emotionSource.metadata.storageKey, emotionSource.metadata.content, { cacheMiss: true });
                    if (!sourceDataUrl) throw new Error(translate("canvasPage.retry.emotionSourceUnreadable"));
                    const artifacts = await buildEmotionImageArtifacts(sourceDataUrl, emotionEdit.faceBox, emotionSource.metadata.naturalWidth || 0, emotionSource.metadata.naturalHeight || 0);
                    const emotionSize = emotionGenerationSizeFor(modelCapabilityConfigFor(generationConfig, generationConfig.model).image!.size, artifacts.editRegion);
                    const emotionConfig = { ...generationConfig, size: emotionSize, quality: !generationConfig.quality || generationConfig.quality === "auto" ? "high" : generationConfig.quality };
                    const imageProfile = modelCapabilityConfigFor(emotionConfig, emotionConfig.model).image!;
                    const editPlan = resolveEmotionEditPlan(imageProfile.references.maskSupported);
                    const sourceReference = sourceNodeReferenceImages(emotionSource)[0];
                    if (!sourceReference) throw new Error(translate("canvasPage.retry.emotionSourceUnavailable"));
                    const editReference = { id: `${emotionSource.id}-${emotionEdit.presetId}-edit-region`, name: "emotion-edit-region.png", type: "image/png", dataUrl: artifacts.sourceDataUrl };
                    const characterReference = { id: `${emotionSource.id}-${emotionEdit.presetId}-character`, name: `${emotionEdit.characterName}-face.jpg`, type: "image/jpeg", dataUrl: artifacts.characterDataUrl };
                    const nextEmotionEdit = { ...emotionEdit, editRegion: artifacts.editRegion, sourceWidth: artifacts.imageWidth, sourceHeight: artifacts.imageHeight, providerSize: emotionConfig.size, editMode: editPlan.mode };
                    const providerPrompt = normalizeEmotionPromptForProvider(mediaPrompt);
                    const mask = emotionProviderMask(editPlan, { id: `${emotionSource.id}-emotion-mask`, name: "emotion-mask.png", type: "image/png", dataUrl: artifacts.maskDataUrl });
                    if (editPlan.notice) message.info(editPlan.notice);
                    const generationMetadata = { ...buildImageGenerationMetadata("edit", emotionConfig, 1, [sourceReference]), size: `${artifacts.imageWidth}x${artifacts.imageHeight}` };
                    setNodes((current) =>
                        current.map((item) =>
                            item.id === node.id
                                ? {
                                      ...item,
                                      metadata: { ...item.metadata, prompt: providerPrompt, ...generationMetadata, ...styleMetadata, ...skillMetadata, emotionEdit: nextEmotionEdit },
                                  }
                                : item,
                        ),
                    );
                    await runAndConsumeRetry({
                        projectId,
                        nodeId: node.id,
                        mode: "image",
                        prompt: providerPrompt,
                        config: emotionConfig,
                        referenceImages: [editReference, characterReference],
                        mask,
                        signal: controller.signal,
                        metadata: {
                            retry: true,
                            sourceNodeId: emotionSource.id,
                            edit: "emotion",
                            emotionEditMode: editPlan.mode,
                            emotion: nextEmotionEdit,
                            resolvedCharacterVersions: context?.resolvedCharacterVersions || [],
                            ...styleMetadata,
                            ...skillMetadata,
                        },
                    });
                    return;
                }

                const generationMetadata = savedImageMetadata?.generationType
                    ? {
                          generationType: savedImageMetadata.generationType,
                          model: generationConfig.model,
                          producedModelCandidate: producedModelCandidateForGeneration(generationConfig),
                          size: generationConfig.size,
                          quality: generationConfig.quality,
                          transparentBackground: generationConfig.transparentBackground,
                          count: savedImageMetadata.count || 1,
                          references: savedImageMetadata.references,
                      }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                setNodes((current) =>
                    current.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: { ...item.metadata, prompt: mediaPrompt, ...generationMetadata, ...styleMetadata, ...skillMetadata },
                              }
                            : item,
                    ),
                );
                await runAndConsumeRetry({
                    projectId,
                    nodeId: node.id,
                    mode: "image",
                    prompt: mediaPrompt,
                    config: generationConfig,
                    referenceImages: useReferenceImages ? retryImages : [],
                    signal: controller.signal,
                    metadata: {
                        retry: true,
                        sourceNodeId: sourceNode.id,
                        layerDecomposition: Boolean(node.metadata?.layerDecomposition),
                        ...(node.metadata?.layerDecomposition ? { edit: "layer-decomposition" } : {}),
                        resolvedCharacterVersions: context?.resolvedCharacterVersions || [],
                        promptTemplateOperation: node.metadata?.promptTemplateOperation,
                        promptTemplateVariables: node.metadata?.promptTemplateVariables,
                        ...styleMetadata,
                        ...skillMetadata,
                    },
                });
            } catch (error) {
                if (controller.signal.aborted) return;
                const failure = generationFailureMetadata(error, retryPromptSource);
                const cancelled = isGenerationCanceled(error);
                if (!cancelled) notifyRetryError(error, failure.errorDetails);
                setNodes((current) =>
                    current.map((item) => {
                        if (item.id !== node.id) return item;
                        if (operationId) return markCanvasDeliveryFailure(item, operationId, failure, cancelled);
                        if (cancelled || item.metadata?.status === "success" || (serverDelivery && item.metadata?.taskId)) return item;
                        const submissionFailed = !item.metadata?.taskId && item.metadata?.taskStage !== "submission_unknown";
                        return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...(submissionFailed ? { submissionFailed: true } : {}), ...failure } };
                    }),
                );
            } finally {
                finishGenerationRequest(node.id, controller);
                setRunningNodeId(null);
            }
        },
        [
            addedSkills,
            applyGenerationTaskResult,
            assets,
            bindGenerationTask,
            connectionsRef,
            domainProjectId,
            effectiveConfig,
            finishGenerationRequest,
            isAiConfigReady,
            message,
            nodesRef,
            processImageUpscale,
            projectId,
            setNodes,
            setRunningNodeId,
            startGenerationRequest,
        ],
    );
}

// 生成类型必须由明确的节点契约决定，未知节点不能降级成图片任务。
function retryModeForNode(type: CanvasNodeTypeId): CanvasNodeGenerationMode | null {
    if (type === CanvasNodeType.Text) return "text";
    if (type === CanvasNodeType.Image) return "image";
    if (type === CanvasNodeType.Video) return "video";
    if (type === CanvasNodeType.Audio) return "audio";
    return null;
}

function markMissingReferences(nodeId: string, setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>) {
    setNodes((current) =>
        current.map((item) => {
            if (item.id !== nodeId) return item;
            const submissionFailed = !item.metadata?.taskId && item.metadata?.taskStage !== "submission_unknown";
            return { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, ...(submissionFailed ? { submissionFailed: true } : {}), errorDetails: translate("canvasPage.retry.referenceLost") } };
        }),
    );
}
