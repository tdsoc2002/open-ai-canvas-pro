import { translate } from "@/i18n";
import { nanoid } from "nanoid";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { canGenerateImageInPlace, findAvailableGenerationGroupPosition, imageGenerationChildPosition, imageGenerationGroupSize } from "@/lib/canvas/canvas-generation-layout";
import { hasImageBatchResult, reconcileImageBatchRoot, retireImageBatchChildren } from "@/lib/canvas/canvas-image-batch-retry";
import { buildImageGenerationNodeTitle, canvasMediaTitleNumber, manualNodeTitle, nextCanvasMediaTitleNumber } from "@/lib/canvas/canvas-generation-title";
import { fitImageNodeSize, imageNodeSizeFromRatio } from "@/lib/canvas/canvas-node-size";
import { canvasImageReferenceLimitError, buildImageGenerationMetadata, getGenerationCount, isGenerationCanceled, resetGenerationTaskMetadata, runCanvasGenerationTaskToConsumer } from "@/lib/canvas/canvas-project-generation";
import { imageGenerationReferenceConnections } from "@/lib/canvas/canvas-resource-references";
import { followsReferenceImageSize } from "@/lib/canvas/canvas-reference-image-size";
import { canvasGenerationPromptMetadata } from "@/lib/canvas/canvas-generation-submission";
import { isGenerationTaskCapacityError } from "@/lib/canvas/canvas-generation-batch";
import { batchOutputResultPending } from "@/lib/canvas/canvas-batch-references";
import { mediaVersionFieldsBeforeReplace } from "@/lib/canvas/canvas-media-versions";
import { generationFailureMetadata } from "@/lib/generation-error";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { markCanvasDeliveryFailure } from "@/lib/canvas/canvas-task-state";

import type { CanvasGenerationExecution } from "./canvas-generation-executor-types";

const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;

export async function executeImageGeneration(
    {
        nodeId,
        sourceNode,
        canvasNodes,
        canvasConnections,
        prompt,
        effectivePrompt,
        generationConfig,
        generationContext,
        controller,
        projectId,
        setNodes,
        setConnections,
        setSelectedNodeIds,
        setSelectedConnectionId,
        setDialogNodeId,
        startGenerationRequest,
        finishGenerationRequest,
        bindGenerationTask,
        applyGenerationTaskResult,
        styleMetadata,
        skillMetadata,
        taskContext,
        retryContext,
        showError,
        registerPendingNodeIds,
        prepareMediaDelivery,
    }: CanvasGenerationExecution,
    runTask?: Parameters<typeof runCanvasGenerationTaskToConsumer>[1]["runTask"],
) {
    const referenceLimitError = canvasImageReferenceLimitError(generationConfig, generationContext.referenceImages);
    if (referenceLimitError) {
        showError(referenceLimitError);
        return;
    }
    const count = getGenerationCount(generationConfig.count);
    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
    const isExistingImageNode = isImageNode && hasImageBatchResult(sourceNode);
    const reuseSourceNode = canGenerateImageInPlace(sourceNode, count);
    const keepBatchResult = reuseSourceNode && batchOutputResultPending(sourceNode?.metadata);
    const retired = reuseSourceNode && sourceNode ? retireImageBatchChildren(sourceNode, canvasNodes, canvasConnections) : { nodes: canvasNodes, connections: canvasConnections, removedIds: [] as string[] };
    const workingNodes = retired.nodes;
    const workingConnections = retired.connections;
    // 已有图片生成新结果并保留旧版本；参考图只来自入边，避免把旧结果误当成自身输入。
    const referenceImages = generationContext.referenceImages;
    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, count, referenceImages);
    // 生成会把实际尺寸写回节点；来源尺寸不是用户所选时保留跟随标记，换参考图后重新生成仍取新参考图比例。
    const sizeSourceMetadata = followsReferenceImageSize(sourceNode) ? { imageSizeSource: "reference" as const } : {};
    const parentConfig = NODE_DEFAULT_SIZE[isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
    const imageDefaults = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    // 生成中占位框按设置比例显示，避免 16:9 任务显示成默认 340x240。
    const requestedImageSize = imageNodeSizeFromRatio(generationConfig.size || "auto");
    const imageConfig = requestedImageSize || imageDefaults;
    // auto 图生图沿用来源节点尺寸；用户明确选择比例时必须以目标比例创建节点。
    const referenceNode = referenceImages.length === 1 ? canvasNodes.find((node) => node.id === referenceImages[0].id && node.type === CanvasNodeType.Image) : undefined;
    const referenceSize = referenceImages.length === 1 && referenceImages[0].width && referenceImages[0].height ? fitImageNodeSize(referenceImages[0].width, referenceImages[0].height) : undefined;
    const imageSizeSource = requestedImageSize ? undefined : isExistingImageNode ? sourceNode : referenceNode;
    const outputNodeSize =
        reuseSourceNode && sourceNode?.metadata?.manualSize
            ? { width: sourceNode.width, height: sourceNode.height }
            : !requestedImageSize && !isExistingImageNode && referenceSize
              ? referenceSize
              : imageSizeSource
                ? fitImageNodeSize(imageSizeSource.metadata?.naturalWidth || imageSizeSource.width, imageSizeSource.metadata?.naturalHeight || imageSizeSource.height)
                : imageConfig;
    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
    const parentWidth = sourceNode?.width || parentConfig.width;
    const parentHeight = sourceNode?.height || parentConfig.height;
    const rootId = reuseSourceNode ? nodeId : nanoid();
    const creationRootId = isImageNode ? taskContext?.creationRootId || nodeId : rootId;
    const childIds = count > 1 ? Array.from({ length: count }, () => nanoid()) : [];
    const targetIds = count > 1 ? childIds : [rootId];
    registerPendingNodeIds([rootId, ...childIds]);
    const rootWidth = outputNodeSize.width;
    const rootHeight = outputNodeSize.height;
    const preferredPosition = {
        x: parentPosition.x + parentWidth + 96,
        y: parentPosition.y + parentHeight / 2 - rootHeight / 2,
    };
    const rootPosition = reuseSourceNode ? parentPosition : findAvailableGenerationGroupPosition(workingNodes, preferredPosition, imageGenerationGroupSize({ width: rootWidth, height: rootHeight }, outputNodeSize, childIds.length));
    const reusedNode = reuseSourceNode ? canvasNodes.find((node) => node.id === nodeId) : undefined;
    const keptTitle = manualNodeTitle(reusedNode);
    const imageNumber = (count === 1 && reusedNode ? canvasMediaTitleNumber(reusedNode.title, "image") : 0) || nextCanvasMediaTitleNumber(workingNodes, "image");

    const rootNode: CanvasNodeData = {
        id: rootId,
        type: CanvasNodeType.Image,
        title: keptTitle ?? buildImageGenerationNodeTitle(imageNumber, sourceNode),
        position: rootPosition,
        width: rootWidth,
        height: rootHeight,
        metadata: {
            ...resetGenerationTaskMetadata(reuseSourceNode ? sourceNode?.metadata : undefined, NODE_STATUS_LOADING),
            creationRootId,
            manualTitle: Boolean(keptTitle),
            // 原位生成会清空旧图，先把它登记进版本历史，失败时也能从版本面板恢复。
            ...(reuseSourceNode ? mediaVersionFieldsBeforeReplace(sourceNode) : {}),
            imageLayerGroup: undefined,
            layerDecomposition: undefined,
            imageLayerWorkflow: undefined,
            experimentalLayerPlan: undefined,
            layerExtraction: undefined,
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            status: NODE_STATUS_LOADING,
            size: generationConfig.size,
            ...sizeSourceMetadata,
            isBatchRoot: count > 1,
            batchChildIds: count > 1 ? childIds : undefined,
            batchFailedCount: count > 1 ? 0 : undefined,
            batchUsesReferenceImages: referenceImages.length > 0,
            primaryImageId: undefined,
            content: keepBatchResult ? sourceNode?.metadata?.content : reuseSourceNode ? "" : undefined,
            storageKey: keepBatchResult ? sourceNode?.metadata?.storageKey : undefined,
            assetId: keepBatchResult ? sourceNode?.metadata?.assetId : undefined,
            ...generationMetadata,
            ...styleMetadata,
            ...skillMetadata,
            imageBatchExpanded: count > 1 ? true : undefined,
            generationErrorCode: undefined,
            resourceReloadAvailable: undefined,
            failedPromptFingerprint: undefined,
        },
    };
    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
        id,
        type: CanvasNodeType.Image,
        title: keptTitle ? `${keptTitle} · ${index + 1}` : buildImageGenerationNodeTitle(imageNumber + index, sourceNode),
        position: imageGenerationChildPosition(rootNode.position, rootNode.width, outputNodeSize, index),
        width: outputNodeSize.width,
        height: outputNodeSize.height,
        metadata: {
            ...canvasGenerationPromptMetadata(prompt, effectivePrompt),
            manualTitle: Boolean(keptTitle),
            status: NODE_STATUS_LOADING,
            size: generationConfig.size,
            ...sizeSourceMetadata,
            batchRootId: rootId,
            creationRootId,
            ...generationMetadata,
            ...styleMetadata,
            ...skillMetadata,
            generationErrorCode: undefined,
            resourceReloadAvailable: undefined,
            failedPromptFingerprint: undefined,
        },
    }));
    const connectsSelf = !isExistingImageNode || referenceImages.some((img) => img.id === nodeId);
    const batchConnections = [
        ...(reuseSourceNode ? [] : imageGenerationReferenceConnections(nodeId, rootId, workingNodes, workingConnections, nanoid)),
        ...(reuseSourceNode || !connectsSelf ? [] : [{ id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]),
        ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId })),
    ];

    const nextNodes: CanvasNodeData[] = [
        ...workingNodes.map((node) => {
            if (node.id !== nodeId) return node;
            if (reuseSourceNode) return { ...node, position: rootNode.position, width: rootNode.width, height: rootNode.height, title: rootNode.title, metadata: rootNode.metadata };
            if (isImageNode) return node;
            const sourceTitle = manualNodeTitle(node);
            return {
                ...node,
                type: CanvasNodeType.Text,
                title: sourceTitle ?? (prompt.slice(0, 32) || "Prompt"),
                width: parentConfig.width,
                height: parentConfig.height,
                metadata: { ...node.metadata, manualTitle: Boolean(sourceTitle), content: prompt, richText: undefined, prompt, composerContent: prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
            };
        }),
        ...(reuseSourceNode ? [] : [rootNode]),
        ...childNodes,
    ];

    setNodes(nextNodes);
    setConnections((current) => {
        const removed = new Set(retired.removedIds);
        return [...current.filter((connection) => !removed.has(connection.fromNodeId) && !removed.has(connection.toNodeId)), ...batchConnections];
    });
    setSelectedNodeIds(new Set([nodeId]));
    setSelectedConnectionId(null);
    setDialogNodeId(nodeId);

    const operationIds = await prepareMediaDelivery(targetIds);
    if (controller.signal.aborted) return;
    targetIds.forEach((targetId) => startGenerationRequest(targetId, nodeId, nodeId, controller));
    if (count > 1) startGenerationRequest(rootId, nodeId, nodeId, controller);
    let hasSuccess = false;
    let interrupted = false;
    let firstError: string | undefined;
    await Promise.all(
        targetIds.map(async (targetId, index) => {
            try {
                await runCanvasGenerationTaskToConsumer(
                    {
                        projectId,
                        nodeId: targetId,
                        ...retryContext,
                        clientOperationId: operationIds[index],
                        mode: "image",
                        prompt: effectivePrompt,
                        config: { ...generationConfig, count: "1" },
                        referenceImages,
                        signal: controller.signal,
                        metadata: {
                            assetTitle: childNodes.find((node) => node.id === targetId)?.title || rootNode.title,
                            sourceNodeId: nodeId,
                            ...taskContext,
                            creationRootId,
                            creationTitle: isImageNode ? sourceNode.title : rootNode.title,
                            resolvedCharacterVersions: generationContext.resolvedCharacterVersions,
                            promptTemplateOperation: sourceNode?.metadata?.promptTemplateOperation,
                            promptTemplateVariables: sourceNode?.metadata?.promptTemplateVariables,
                            ...styleMetadata,
                            ...skillMetadata,
                            serverDelivery: true,
                        },
                    },
                    {
                        runTask,
                        bindTask: (task) => bindGenerationTask(targetId, task),
                        consumeTask: (task) => applyGenerationTaskResult(targetId, task),
                    },
                );
                hasSuccess = true;
            } catch (error) {
                if (controller.signal.aborted) return;
                if (count === 1 && isGenerationTaskCapacityError(error)) throw error;
                const failure = generationFailureMetadata(error, prompt);
                interrupted = true;
                if (!isGenerationCanceled(error)) firstError ??= failure.errorDetails;
                setNodes((current) => current.map((node) => (node.id === targetId ? markCanvasDeliveryFailure(node, operationIds[index], failure, isGenerationCanceled(error)) : node)));
            } finally {
                finishGenerationRequest(targetId, controller);
            }
        }),
    );
    if (count > 1) finishGenerationRequest(rootId, controller);
    // 离开页面只结束观察，已提交的子节点由后台接管，不能按未完成批次移除。
    if (controller.signal.aborted || !interrupted) return;
    if (firstError) showError(hasSuccess ? translate("canvasPage.generation.someImagesFailed") : firstError);
    if (count > 1)
        setNodes((current) =>
            current.map((node) => {
                if (node.id !== rootId || !node.metadata?.batchChildIds?.every((id) => childIds.includes(id))) return node;
                const reconciled = reconcileImageBatchRoot(node, current);
                if (reconciled.metadata?.status !== "error") return reconciled;
                const failedChildren = current.filter((item) => childIds.includes(item.id) && item.metadata?.status === "error");
                const allUnsubmitted = failedChildren.length > 0 && failedChildren.every((item) => Boolean(item.metadata?.submissionFailed && !item.metadata.taskId));
                return allUnsubmitted ? { ...reconciled, metadata: { ...reconciled.metadata, submissionFailed: true } } : reconciled;
            }),
        );
}
