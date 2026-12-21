import { translate } from "@/i18n";
import { createElement, Fragment, useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button } from "antd";

import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { assetCategoryLabel } from "@/lib/asset-category";
import { isAssetInLibrary } from "@/lib/asset-library-membership";
import { useAssetStore } from "@/stores/use-asset-store";
import { FOLDER_COLLAPSED_HEIGHT, FOLDER_COLLAPSED_WIDTH, FRAME_COLLAPSED_HEIGHT, FRAME_COLLAPSED_WIDTH, getFrameChildIds, isCanvasFolderNode, isFrameNode } from "@/lib/canvas/canvas-frame";
import {
    buildCanvasMediaDownloadFileName,
    canDownloadCanvasNodeMedia,
    canvasMediaFileExtension,
    downloadImageConvertedToFormat,
    imageDownloadTaskId,
    isCanvasMediaCompositePending,
    preferredImageDownloadFormat,
    requestedImageDownload,
    withFileExtension,
} from "@/lib/canvas/canvas-media-download";
import { taskImagePixels } from "@/lib/canvas/canvas-generation-task-sync";
import { ApiError } from "@/services/api/request";
import { queryGenerationTask } from "@/services/api/task-center";
import { resourceIdFromStorageKey, resourceFileUrl } from "@/services/api/resources";
import { writeCanvasNodePrompt } from "@/lib/canvas/canvas-node-prompt";
import { applyBatchPrimaryImage, applyNodeConfigPatch } from "@/lib/canvas/canvas-project-domain";
import { resetGenerationTaskMetadata } from "@/lib/canvas/canvas-project-generation";
import { CONTENT_MODERATION_ERROR_CODE, isContentModerationError } from "@/lib/generation-error";
import { downloadBrowserMedia, resolveBrowserMediaDownloadHref, startBrowserDownload } from "@/services/browser-download";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { saveExistingAssetToLibrary } from "@/services/asset-library";
import { assertCurrentUserSession, captureUserSession, getActiveUserScope, isUserSessionInvalidated } from "@/lib/user-scope";
import { canvasEditLeases } from "@/services/canvas-edit-leases";
import type { AiConfig } from "@/stores/use-config-store";
import { CanvasNodeType, type CanvasFolderStyle, type CanvasFolderTheme, type CanvasNodeData, type CanvasNodeMetadata, type Position } from "@/types/canvas";

// Chrome 对同一页面连续触发的下载会先询问一次「下载多个文件」，间隔过短时后续点击可能被丢弃。
const BATCH_DOWNLOAD_INTERVAL_MS = 400;

type UseCanvasNodeEditorOptions = {
    config: AiConfig;
    canvasId: string;
    canvasTitle: string;
    domainProjectId?: string;
    nodesRef: { current: CanvasNodeData[] };
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
    setToolbarNodeId: Dispatch<SetStateAction<string | null>>;
    setHoveredNodeId: Dispatch<SetStateAction<string | null>>;
};

export function useCanvasNodeEditor({ config, canvasId, canvasTitle, domainProjectId, nodesRef, setNodes, setSelectedNodeIds, setSelectedConnectionId, setDialogNodeId, setToolbarNodeId, setHoveredNodeId }: UseCanvasNodeEditorOptions) {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());
    const batchMotionTimers = useRef(new Map<string, number>());
    useEffect(
        () => () => {
            batchMotionTimers.current.forEach((timer) => window.clearTimeout(timer));
        },
        [],
    );

    const handleNodeResize = useCallback(
        (nodeId: string, width: number, height: number, position?: Position) => {
            setNodes((current) => {
                let changed = false;
                const next = current.map((node) => {
                    if (node.id !== nodeId || node.metadata?.locked) return node;
                    const nextPosition = position || node.position;
                    if (node.width === width && node.height === height && node.position.x === nextPosition.x && node.position.y === nextPosition.y) return node;
                    changed = true;
                    // 打上「用户手动定过尺寸」标记：图片按真实比例自动适配时要避让它，
                    // 否则每次图片重新加载都会把用户拉过的尺寸改回去。
                    const resized = { ...node, width, height, position: nextPosition, metadata: { ...node.metadata, manualSize: true } };
                    if (!isFrameNode(node) || node.metadata?.frame?.collapsed) return resized;
                    return { ...resized, metadata: { ...resized.metadata, frame: { collapsed: false, expandedWidth: width, expandedHeight: height } } };
                });
                return changed ? next : current;
            });
        },
        [setNodes],
    );

    const toggleFrameCollapsed = useCallback(
        (nodeId: string) => {
            const frame = nodesRef.current.find((node) => node.id === nodeId && isFrameNode(node));
            if (!frame) return;
            const collapsed = Boolean(frame.metadata?.frame?.collapsed);
            const childIds = getFrameChildIds(nodeId, nodesRef.current);
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const frameState = node.metadata?.frame;
                    const folder = isCanvasFolderNode(node);
                    return collapsed
                        ? {
                              ...node,
                              width: frameState?.expandedWidth || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width,
                              height: frameState?.expandedHeight || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height,
                              metadata: {
                                  ...node.metadata,
                                  frame: { collapsed: false, expandedWidth: frameState?.expandedWidth || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].width, expandedHeight: frameState?.expandedHeight || NODE_DEFAULT_SIZE[CanvasNodeType.Frame].height },
                              },
                          }
                        : {
                              ...node,
                              width: folder ? FOLDER_COLLAPSED_WIDTH : FRAME_COLLAPSED_WIDTH,
                              height: folder ? FOLDER_COLLAPSED_HEIGHT : FRAME_COLLAPSED_HEIGHT,
                              metadata: { ...node.metadata, frame: { collapsed: true, expandedWidth: node.width, expandedHeight: node.height } },
                          };
                }),
            );
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            setDialogNodeId((current) => (current && childIds.has(current) ? null : current));
            setToolbarNodeId(null);
            setHoveredNodeId(null);
        },
        [nodesRef, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds, setToolbarNodeId],
    );

    const handleNodeTitleChange = useCallback(
        (nodeId: string, title: string) => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked || node.title === title || !canvasEditLeases.input(canvasId, nodeId)) return false;
            // 标记为用户命名：之后原位重新生成沿用这个名称，不再用提示词开头覆盖。标题逐字输入时 metadata 只换一次引用。
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, title, metadata: node.metadata?.manualTitle ? node.metadata : { ...node.metadata, manualTitle: true } } : node)));
            return true;
        },
        [canvasId, nodesRef, setNodes],
    );

    const handleFolderStyleChange = useCallback(
        (nodeId: string, style: CanvasFolderStyle) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
                    const folder = node.metadata!.folder!;
                    return { ...node, metadata: { ...node.metadata, folder: { ...folder, style, createdAt: folder.createdAt || new Date().toISOString() } } };
                }),
            );
        },
        [setNodes],
    );

    const handleFolderThemeChange = useCallback(
        (nodeId: string, theme: CanvasFolderTheme) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId || !isCanvasFolderNode(node)) return node;
                    const folder = node.metadata!.folder!;
                    return { ...node, metadata: { ...node.metadata, folder: { ...folder, theme, themeCover: undefined, createdAt: folder.createdAt || new Date().toISOString() } } };
                }),
            );
        },
        [setNodes],
    );

    const toggleNodeFreeResize = useCallback(
        (nodeId: string) => {
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const freeResize = !node.metadata?.freeResize;
                    if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                    const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                    const height = node.width / ratio;
                    return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
                }),
            );
        },
        [setNodes],
    );

    const handleNodeContentChange = useCallback(
        (nodeId: string, content: string) => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked || node.metadata?.content === content || !canvasEditLeases.input(canvasId, nodeId)) return;
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content, richText: undefined } } : node)));
        },
        [canvasId, nodesRef, setNodes],
    );

    const toggleBatchExpanded = useCallback(
        (nodeId: string) => {
            const root = nodesRef.current.find((node) => node.id === nodeId);
            if (!root?.metadata?.isBatchRoot) return;
            const isExpanded = Boolean(root.metadata.imageBatchExpanded);
            window.clearTimeout(batchMotionTimers.current.get(nodeId));
            const updateMotionState = isExpanded ? setCollapsingBatchIds : setOpeningBatchIds;
            const clearMotionState = isExpanded ? setOpeningBatchIds : setCollapsingBatchIds;
            clearMotionState((current) => {
                const next = new Set(current);
                next.delete(nodeId);
                return next;
            });
            updateMotionState((current) => new Set(current).add(nodeId));
            batchMotionTimers.current.set(
                nodeId,
                window.setTimeout(
                    () => {
                        batchMotionTimers.current.delete(nodeId);
                        updateMotionState((current) => {
                            const next = new Set(current);
                            next.delete(nodeId);
                            return next;
                        });
                    },
                    isExpanded ? 320 : 445 + (root.metadata.batchChildIds?.length || 1) * 24,
                ),
            );
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } } : node)));
            if (isExpanded) {
                const childIds = new Set(root.metadata.batchChildIds || []);
                setSelectedNodeIds((current) => {
                    let hadChild = false;
                    const next = new Set<string>();
                    current.forEach((id) => {
                        if (childIds.has(id)) hadChild = true;
                        else next.add(id);
                    });
                    if (!hadChild) return current;
                    next.add(nodeId);
                    return next;
                });
                setDialogNodeId((current) => (current && (current === nodeId || childIds.has(current)) ? null : current));
                setToolbarNodeId((current) => (current && childIds.has(current) ? null : current));
                setHoveredNodeId((current) => (current && childIds.has(current) ? null : current));
            } else {
                setDialogNodeId((current) => (current === nodeId ? null : current));
            }
        },
        [nodesRef, setDialogNodeId, setHoveredNodeId, setNodes, setSelectedNodeIds, setToolbarNodeId],
    );

    const setBatchPrimary = useCallback(
        (child: CanvasNodeData) => {
            const rootId = child.metadata?.batchRootId;
            if (!rootId || !child.metadata?.content) return;
            setNodes((current) => current.map((node) => (node.id === rootId ? applyBatchPrimaryImage(node, child) : node)));
        },
        [setNodes],
    );

    const handleNodePromptChange = useCallback(
        (nodeId: string, prompt: string): boolean => {
            const node = nodesRef.current.find((node) => node.id === nodeId);
            if (!node || node.metadata?.locked) return false;
            if (prompt === (node.metadata?.composerContent ?? node.metadata?.prompt ?? "")) return true;
            if (!canvasEditLeases.input(canvasId, nodeId)) return false;
            setNodes((current) =>
                current.map((node) => {
                    if (node.id !== nodeId) return node;
                    const previousPrompt = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
                    const promptChanged = prompt !== previousPrompt;
                    const moderationFailure = node.metadata?.generationErrorCode === CONTENT_MODERATION_ERROR_CODE || isContentModerationError(node.metadata?.errorDetails);
                    const metadata = moderationFailure && promptChanged ? resetGenerationTaskMetadata(node.metadata, node.metadata?.content ? "success" : "idle") : node.metadata;
                    return writeCanvasNodePrompt(node, prompt, {
                        metadata,
                        clearPromptTemplate: promptChanged && Boolean(metadata?.promptTemplateOperation),
                    });
                }),
            );
            return true;
        },
        [canvasId, nodesRef, setNodes],
    );

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.metadata?.imageLayerGroup?.compositeStatus && node.metadata.imageLayerGroup.compositeStatus !== "ready") {
                message.warning(translate("canvasPage.nodeEditor.waitCompositeSave"));
                return;
            }
            if (node.type !== CanvasNodeType.Text && node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) return message.error(translate("canvasPage.nodeEditor.typeNotSavable"));
            if (!node.metadata?.content?.trim() && (node.type === CanvasNodeType.Text || !node.metadata?.storageKey?.trim())) return message.error(translate("canvasPage.nodeEditor.nothingToSave"));
            try {
                const scope = getActiveUserScope();
                const result = await ensureCanvasNodeAsset({ canvasId, domainProjectId, node, source: "canvas-manual" });
                if (scope !== getActiveUserScope()) return;
                setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, assetId: result.assetId } } : item)));
                if (domainProjectId) await queryClient.invalidateQueries({ queryKey: ["project", domainProjectId] });
                if (scope !== getActiveUserScope()) return;
                if (result.syncPending) {
                    message.warning("素材已保存在本机，尚未加入素材库，请同步后重试。");
                    return;
                }
                await saveExistingAssetToLibrary(result.assetId, scope, resourceIdFromStorageKey(node.metadata?.storageKey));
                if (scope === getActiveUserScope()) message.success({ key: `asset-category-${canvasId}-${node.id}`, content: translate("canvasPage.nodeEditor.savedToLibrary") });
            } catch (error) {
                message.error(error instanceof Error ? error.message : translate("canvasPage.nodeEditor.saveAssetFailed"));
            }
        },
        [canvasId, domainProjectId, message, queryClient, setNodes],
    );

    const handleConfigNodeChange = useCallback(
        (nodeId: string, patch: Partial<CanvasNodeMetadata>): boolean => {
            const target = nodesRef.current.find((node) => node.id === nodeId);
            if (!target) return false;
            const changesPrompt = (["prompt", "composerContent"] as const).some((key) => Object.hasOwn(patch, key) && patch[key] !== target.metadata?.[key]);
            if (changesPrompt && (target.metadata?.locked || !canvasEditLeases.input(canvasId, nodeId))) return false;
            setNodes((current) => {
                const next = current.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch, config) : node));
                // 生成入口读取 nodesRef；同步写入，避免刚修改工作流比例就立即生成时仍提交旧值。
                nodesRef.current = next;
                return next;
            });
            if (!patch.assetCategory) return true;
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node || (!node.metadata?.content?.trim() && !node.metadata?.storageKey?.trim())) return true;
            const scope = getActiveUserScope();
            const key = `asset-category-${canvasId}-${nodeId}`;
            const updatedNode = applyNodeConfigPatch(node, patch, config);
            void ensureCanvasNodeAsset({ canvasId, domainProjectId, node: updatedNode, source: "canvas-manual", category: patch.assetCategory })
                .then(async (result) => {
                    if (scope !== getActiveUserScope()) return;
                    setNodes((current) => current.map((item) => (item.id === nodeId ? { ...item, metadata: { ...item.metadata, assetId: result.assetId } } : item)));
                    if (domainProjectId) await queryClient.invalidateQueries({ queryKey: ["project", domainProjectId] });
                    if (scope !== getActiveUserScope()) return;
                    if (result.syncPending) {
                        message.warning({ key, content: translate("canvasPage.nodeEditor.assetCategoryPending") });
                        return;
                    }
                    const asset = useAssetStore.getState().assets.find((item) => item.id === result.assetId);
                    if (asset && !isAssetInLibrary(asset)) {
                        const onClick = () => {
                            message.destroy(key);
                            const current = nodesRef.current.find((item) => item.id === nodeId);
                            if (scope === getActiveUserScope() && current?.metadata?.assetId === result.assetId) void saveNodeAsset(current);
                        };
                        message.info({
                            key,
                            duration: 8,
                            content: [
                                translate("canvasPage.nodeEditor.assetCategoryNotSaved", { category: assetCategoryLabel(asset.category) }),
                                createElement(Button, { key: "save", type: "link", size: "small", onClick }, translate("canvasPage.nodeEditor.saveToLibrary")),
                            ],
                        });
                        return;
                    }
                    void queryClient.invalidateQueries({ queryKey: ["canvas-workspace-assets"] });
                    message.success({ key, content: translate("canvasPage.nodeEditor.assetCategoryUpdated") });
                })
                .catch((error) => message.error(error instanceof Error ? error.message : translate("canvasPage.nodeEditor.assetCategoryFailed")));
            return true;
        },
        [canvasId, config, domainProjectId, message, nodesRef, queryClient, saveNodeAsset, setNodes],
    );

    const downloadNodeImage = useCallback(
        async (node: CanvasNodeData) => {
            if (node.metadata?.imageLayerGroup?.compositeStatus && node.metadata.imageLayerGroup.compositeStatus !== "ready") {
                message.warning(translate("canvasPage.nodeEditor.waitCompositeDownload"));
                return;
            }
            const supported = node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio;
            const content = node.metadata?.content?.trim();
            const storageKey = node.metadata?.storageKey?.trim();
            if (!supported || (!content && !storageKey)) return;
            try {
                const downloadName = buildCanvasMediaDownloadFileName(canvasTitle, node);
                // 兑现图像设置里的输出格式：模型/渠道可能忽略 output_format 仍返回 PNG。
                const targetFormat = preferredImageDownloadFormat(node);
                const currentExtension = canvasMediaFileExtension(node);
                const session = captureUserSession();
                const taskId = imageDownloadTaskId(node, nodesRef.current);
                let resize = requestedImageDownload(node);
                if (taskId && storageKey) {
                    const task = await queryGenerationTask(taskId, { signal: session.signal }).catch((error) => {
                        assertCurrentUserSession(session);
                        if (!(error instanceof ApiError) || (error.reason !== "not_found" && error.reason !== "forbidden")) throw error;
                        message.warning(error.message);
                    });
                    assertCurrentUserSession(session);
                    if (task) resize = requestedImageDownload(node, taskImagePixels(task, storageKey));
                }
                if (resize) {
                    const { actual, requested, size } = resize;
                    const choice = await new Promise<"original" | "resized" | undefined>((resolve) => {
                        const dialog = modal.confirm({
                            title: translate("canvasPage.common.sizeMismatch", { actual, requested }),
                            centered: true,
                            icon: null,
                            closable: true,
                            okText: translate("canvasPage.common.downloadResized", { requested }),
                            onOk: () => resolve("resized"),
                            onCancel: () => resolve(undefined),
                            footer: (_, { OkBtn }) =>
                                createElement(
                                    Fragment,
                                    null,
                                    createElement(
                                        Button,
                                        {
                                            onClick: () => {
                                                resolve("original");
                                                dialog.destroy();
                                            },
                                        },
                                        translate("canvasPage.common.downloadOriginal"),
                                    ),
                                    createElement(OkBtn),
                                ),
                        });
                    });
                    if (!choice) return;
                    assertCurrentUserSession(session);
                    if (choice === "original") return await downloadBrowserMedia({ storageKey, url: content, fileName: downloadName });
                    const fileName = downloadName.replace(/\.[^.]+$/, `_${size.join("x")}$&`);
                    await downloadImageConvertedToFormat({ storageKey, url: content, fileName, format: targetFormat ?? "png", size });
                    return;
                }
                const needsConversion = Boolean(targetFormat && currentExtension !== targetFormat && currentExtension !== (targetFormat === "jpeg" ? "jpg" : targetFormat));
                if (targetFormat && needsConversion) {
                    // jpeg：平台端转码（/file?format=jpeg 同源输出，<a download> 可命名，无跨域限制）。
                    if (targetFormat === "jpeg" && storageKey) {
                        const resourceId = resourceIdFromStorageKey(storageKey);
                        if (resourceId) {
                            startBrowserDownload(`${resourceFileUrl(resourceId)}?format=jpeg`, withFileExtension(downloadName, "jpg"));
                            return;
                        }
                    }
                    await downloadImageConvertedToFormat({ storageKey, url: content, fileName: downloadName, format: targetFormat });
                    return;
                }
                await downloadBrowserMedia({ storageKey, url: content, fileName: downloadName });
            } catch (error) {
                if (error instanceof DOMException && error.name === "AbortError") return;
                message.error(error instanceof Error && !(error instanceof TypeError) ? error.message : translate("canvasPage.nodeEditor.downloadFailed"));
            }
        },
        [canvasTitle, message, modal, nodesRef],
    );

    // 框选批量下载：每个媒体节点单独下载一次。先并发换取全部下载地址（资源访问请求会合并为一次），
    // 再按固定间隔逐个交给浏览器，避免连续点击被浏览器合并或丢弃。
    const downloadNodesMedia = useCallback(
        async (nodes: CanvasNodeData[]) => {
            const { signal } = captureUserSession(true);
            if (isUserSessionInvalidated()) return;
            const media = nodes.filter(canDownloadCanvasNodeMedia);
            const pendingCount = media.filter(isCanvasMediaCompositePending).length;
            const targets = media.filter((node) => !isCanvasMediaCompositePending(node));
            if (!targets.length) {
                message.warning(pendingCount ? translate("canvasPage.nodeEditor.waitCompositeDownload") : translate("canvasPage.nodeEditor.noDownloadableMedia"));
                return;
            }
            const now = new Date();
            const items = targets.map((node) => ({ node, fileName: buildCanvasMediaDownloadFileName(canvasTitle, node, now) }));
            const resolved = await Promise.allSettled(
                items.map(({ node, fileName }) =>
                    resolveBrowserMediaDownloadHref({
                        storageKey: node.metadata?.storageKey?.trim(),
                        url: node.metadata?.content?.trim(),
                        fileName,
                    }),
                ),
            );
            if (signal.aborted) return;
            let started = 0;
            const failures: string[] = [];
            for (const [index, result] of resolved.entries()) {
                if (result.status === "rejected") {
                    failures.push(result.reason instanceof Error ? result.reason.message : translate("canvasPage.nodeEditor.downloadFailed"));
                    continue;
                }
                if (started > 0) await new Promise((resolve) => window.setTimeout(resolve, BATCH_DOWNLOAD_INTERVAL_MS));
                if (signal.aborted) return;
                startBrowserDownload(result.value, items[index].fileName);
                started += 1;
            }
            const skipped = nodes.length - targets.length;
            const skippedNote = skipped ? translate("canvasPage.nodeEditor.skippedNote", { count: skipped }) : "";
            if (!started) message.error(translate("canvasPage.nodeEditor.downloadFailedWithReason", { error: failures[0] || translate("canvasPage.nodeEditor.noDownloadableResource") }));
            else if (failures.length) message.warning(translate("canvasPage.nodeEditor.downloadPartial", { count: started, failed: failures.length, error: failures[0], skipped: skippedNote }));
            else message.success(translate("canvasPage.nodeEditor.downloadStarted", { count: started, skipped: skippedNote }));
        },
        [canvasTitle, message],
    );

    const handleFontSizeChange = useCallback(
        (nodeId: string, fontSize: number) => {
            setNodes((current) => current.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
        },
        [setNodes],
    );

    return {
        collapsingBatchIds,
        downloadNodeImage,
        downloadNodesMedia,
        handleConfigNodeChange,
        handleFolderStyleChange,
        handleFolderThemeChange,
        handleFontSizeChange,
        handleNodeContentChange,
        handleNodePromptChange,
        handleNodeResize,
        handleNodeTitleChange,
        openingBatchIds,
        saveNodeAsset,
        setBatchPrimary,
        toggleBatchExpanded,
        toggleFrameCollapsed,
        toggleNodeFreeResize,
    };
}
