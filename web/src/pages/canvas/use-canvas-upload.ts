import { translate } from "@/i18n";
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type Dispatch, type DragEvent, type SetStateAction } from "react";
import { App } from "antd";
import { nanoid } from "nanoid";

import { CANVAS_IMAGE_ASSET_DND_TYPE } from "@/components/canvas/canvas-asset-tray";
import type { InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import type { CanvasUploadQueueItem } from "@/components/canvas/canvas-upload-modal";
import { CANVAS_PROJECT_CHAPTER_DND_TYPE, type CanvasProjectChapterPayload } from "@/lib/canvas/canvas-project-chapter-dnd";
import { NODE_DEFAULT_SIZE } from "@/constant/canvas";
import { getActiveUserScope } from "@/lib/user-scope";
import { audioUploadTitleFromFileName } from "@/lib/audio-upload-title";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { audioMetadata, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-generation-task-sync";
import { createCanvasNode } from "@/lib/canvas/canvas-project-domain";
import { assertCanvasPayloadFits, CANVAS_PAYLOAD_LIMIT, canvasSizeError } from "@/lib/canvas/canvas-payload-size";
import { isAudioFile } from "@/lib/canvas/canvas-project-generation";
import { fitImageNodeSize, fitNodeSize, VIDEO_NODE_MAX_SIZE } from "@/lib/canvas/canvas-node-size";
import { applyCanvasMediaGridLayout, createCanvasMediaGridLayout, type CanvasMediaGridLayout } from "@/lib/canvas/canvas-layout";
import { CANVAS_UPLOAD_ACCEPT, canvasUploadStorageKey, createFileUploadPlaceholder, createQueuedFileUploadPlaceholder, interruptFileUpload, trackCanvasUpload, uploadNodeType, uploadPercent } from "@/lib/canvas/canvas-file-upload";
import { recordReplacedMediaVersion } from "@/lib/canvas/canvas-media-versions";
import { canvasMediaResourceIds, type RecoveredMediaPayload } from "@/lib/canvas/canvas-video-recovery";
import { recoverCanvasUploads, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { uploadMediaFile } from "@/services/file-storage";
import { resolveImageUrl, uploadImage } from "@/services/image-storage";
import { finishImageUploadPreview, registerUploadPreview, releaseUploadPreview } from "@/services/canvas-upload-preview";
import { restoreCanvasUploadResource } from "@/services/canvas-upload-recovery";
import { getProjectUnit } from "@/services/api/projects";
import { ApiError } from "@/services/api/request";
import { ensureCanvasNodeAsset } from "@/services/project-asset-sync";
import { hasRemoteUserDataSyncSession, loadAssetsForUse, saveCanvasNodeBindings, saveRemoteUserDataNow, subscribeRemoteUserDataReady } from "@/services/user-data-sync";
import { getLocalMediaBlob, isLocalStorageKey } from "@/services/user-data-sync-media";
import { useAssetStore, type ImageAsset } from "@/stores/use-asset-store";
import { flushCanvasStorePersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData, type ContextMenuState, type Position } from "@/types/canvas";
import type { CanvasUploadStatus } from "./canvas-project-feedback";

type UseCanvasUploadOptions = {
    canvasId: string;
    domainProjectId?: string;
    uploadRecoveryReady?: boolean;
    nodes: CanvasNodeData[];
    nodesRef: { current: CanvasNodeData[] };
    selectedNodeIdsRef: { current: Set<string> };
    getCanvasCenter: () => Position;
    screenToCanvas: (clientX: number, clientY: number) => Position;
    setNodes: Dispatch<SetStateAction<CanvasNodeData[]>>;
    setSelectedNodeIds: Dispatch<SetStateAction<Set<string>>>;
    setSelectedConnectionId: Dispatch<SetStateAction<string | null>>;
    setContextMenu: Dispatch<SetStateAction<ContextMenuState | null>>;
    setDialogNodeId: Dispatch<SetStateAction<string | null>>;
};

export type StartCanvasUploadStatus = (title: string, detail: string, total?: number, initialStep?: number) => CanvasUploadProgress;

type CanvasUploadProgress = {
    update: (detail: string, step: number) => void;
    done: (detail?: string) => void;
    fail: (detail?: string) => void;
};

type QueuedCanvasUpload = CanvasUploadQueueItem & { layoutBatch: CanvasMediaGridLayout; placed: boolean; localKey?: string; uploadId?: string };
type BatchUploadFile = { nodeId: string; file: File };

type FileNodeUploadOptions = {
    nodeId?: string;
    preserveSelection?: boolean;
    // 批量入口已放置节点。图片初次排版前已经读取了原图尺寸。
    layoutBatch?: CanvasMediaGridLayout;
    // 批量上传由批量入口统一展示进度和汇总提示。
    batch?: { onLocalOnly: () => void; onSyncPending: () => void };
    // Agent 输入框添加的附件：用调用方给的节点 ID（输入框立即就能引用它），不弹全局进度、不改选区；
    // 进度、失败原因和「仅本机」都写在节点上，由输入框的附件卡片展示。占位节点还没建出来就失败时
    // （例如图片读不出尺寸），节点上没处写原因，由 onError 交给输入框。
    quiet?: {
        nodeId: string;
        onProgress?: (percent: number) => void;
        onLocalOnly?: (key: string, reason?: string) => void;
        onSyncPending?: () => void;
        onError?: (details: string) => void;
    };
};

const SILENT_UPLOAD_PROGRESS: CanvasUploadProgress = { update: () => {}, done: () => {}, fail: () => {} };
const NODE_STATUS_SUCCESS = "success" as const;
// 同时上传的文件数：足以重叠网络等待与素材同步，又不会一次性抢满后端上传限流。
const BATCH_UPLOAD_CONCURRENCY = 3;
// 进度回调可能每几毫秒触发一次；节点进度按此间隔合并，避免整份节点数组被高频重建。
const UPLOAD_PROGRESS_PAINT_MS = 120;
// 与画布常规保存窗口对齐，从第一份已登记的素材开始计时，后续文件不延长等待。
const BATCH_BINDING_WINDOW_MS = 1_200;
const CANVAS_BATCH_TABLE_SELECTOR = "[data-canvas-batch-table]";

function isBatchTableDragEvent(event: DragEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target : null;
    return Boolean(target?.closest(CANVAS_BATCH_TABLE_SELECTOR));
}

async function prepareUploadBatch(items: BatchUploadFile[], origin: Position) {
    const prepared: { file: File; node: CanvasNodeData }[] = items.map(({ nodeId, file }) => ({ file, node: createQueuedFileUploadPlaceholder(nodeId, file, origin) }));
    const images = prepared.filter(({ node }) => node.type === CanvasNodeType.Image);
    let next = 0;
    const worker = async () => {
        while (next < images.length) {
            const item = images[next];
            next += 1;
            try {
                const measured = await createFileUploadPlaceholder(item.node.id, item.file, origin);
                item.node = { ...measured, metadata: { ...measured.metadata, fileUpload: "queued" } };
            } catch (error) {
                const errorDetails = error instanceof Error ? error.message : translate("canvasPage.upload.uploadFailed");
                item.node = { ...item.node, metadata: { ...item.node.metadata, fileUpload: "error", errorDetails } };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_UPLOAD_CONCURRENCY, images.length) }, worker));
    return prepared;
}

// 用户用新文件修复缺失节点时，不能把失效的本机引用再写进版本历史。原节点仍可通过撤销恢复。
async function availableReplacementHistory(node: CanvasNodeData) {
    const metadata = node.metadata;
    if (!metadata?.mediaVersions?.length) return node;
    const versions = metadata.mediaVersions;
    const missing = new Set<string>();
    for (const version of versions) {
        const { storageKey, content } = version.media;
        if (version.id === metadata.currentMediaVersionId || !storageKey || !isLocalStorageKey(storageKey)) continue;
        if (content && !content.startsWith("blob:")) continue;
        if (!(await getLocalMediaBlob(storageKey))) missing.add(version.id);
    }
    if (!missing.size) return node;
    return { ...node, metadata: { ...metadata, mediaVersions: versions.filter((version) => !missing.has(version.id)) } };
}

export function useCanvasUpload({
    canvasId,
    domainProjectId,
    uploadRecoveryReady,
    nodes,
    nodesRef,
    selectedNodeIdsRef,
    getCanvasCenter,
    screenToCanvas,
    setNodes,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setContextMenu,
    setDialogNodeId,
}: UseCanvasUploadOptions) {
    const { message } = App.useApp();
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position; preserveSelection?: boolean } | null>(null);
    const assetInsertPositionRef = useRef<Position | null>(null);
    const uploadStatusIdRef = useRef(0);
    const statusTimersRef = useRef<Set<number>>(new Set());
    const fileDragDepthRef = useRef(0);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [uploadModalOpen, setUploadModalOpen] = useState(false);
    const [uploadQueue, setUploadQueue] = useState<CanvasUploadQueueItem[]>([]);
    const [uploadStatus, setUploadStatus] = useState<CanvasUploadStatus | null>(null);
    const [fileDropActive, setFileDropActive] = useState(false);
    const uploadModalOpenRef = useRef(false);
    const uploadQueueRef = useRef<QueuedCanvasUpload[]>([]);
    const uploadBatchLayoutRef = useRef<CanvasMediaGridLayout | null>(null);
    const uploadQueueWorkersRef = useRef(0);
    const scheduleUploadRecoveryRef = useRef<(() => void) | undefined>(undefined);
    const resumeUploadRecoveryRef = useRef<(() => void) | undefined>(undefined);

    const updateUploadQueue = useCallback((updater: (current: QueuedCanvasUpload[]) => QueuedCanvasUpload[]) => {
        const next = updater(uploadQueueRef.current);
        uploadQueueRef.current = next;
        setUploadQueue(next);
        return next;
    }, []);

    const uploadScope = getActiveUserScope();
    const uploadSessionRef = useRef({ active: true, scope: uploadScope, reservedNodeIds: new Set<string>(), previewNodeIds: new Set<string>(), pendingPlacement: Promise.resolve() });
    useEffect(() => {
        const session = { active: true, scope: uploadScope, reservedNodeIds: new Set<string>(), previewNodeIds: new Set<string>(), pendingPlacement: Promise.resolve() };
        uploadSessionRef.current = session;
        uploadQueueRef.current = [];
        setUploadQueue([]);
        uploadBatchLayoutRef.current = null;
        uploadQueueWorkersRef.current = 0;
        return () => {
            session.active = false;
            session.previewNodeIds.forEach(releaseUploadPreview);
            session.previewNodeIds.clear();
            statusTimersRef.current.forEach((timer) => window.clearTimeout(timer));
        };
    }, [canvasId, uploadScope]);

    const placeUploadBatch = useCallback(
        (items: Awaited<ReturnType<typeof prepareUploadBatch>>, layoutBatch: CanvasMediaGridLayout) => {
            if (!items.length) return;
            const placeholders = items.map(({ node, file }) => {
                uploadSessionRef.current.reservedNodeIds.add(node.id);
                if (node.type === CanvasNodeType.Image && node.metadata?.fileUpload !== "error") {
                    registerUploadPreview(node.id, file);
                    uploadSessionRef.current.previewNodeIds.add(node.id);
                }
                layoutBatch.orderedIds.push(node.id);
                return node;
            });
            setNodes((current) => applyCanvasMediaGridLayout([...current, ...placeholders], layoutBatch));
        },
        [setNodes],
    );

    const startUploadStatus = useCallback<StartCanvasUploadStatus>((title, detail, total = 3, initialStep = 1) => {
        const id = (uploadStatusIdRef.current += 1);
        setUploadStatus({ id, title, detail, step: initialStep, total });
        const dismiss = (delay: number) => {
            const timer = window.setTimeout(() => {
                statusTimersRef.current.delete(timer);
                setUploadStatus((current) => (current?.id === id ? null : current));
            }, delay);
            statusTimersRef.current.add(timer);
        };
        return {
            update: (nextDetail: string, step: number) => setUploadStatus((current) => (current?.id === id ? { ...current, detail: nextDetail, step: Math.min(Math.max(step, 0), total) } : current)),
            done: (nextDetail = translate("canvasPage.upload.processDone")) => {
                setUploadStatus((current) => (current?.id === id ? { ...current, detail: nextDetail, step: total, done: true } : current));
                dismiss(850);
            },
            fail: (nextDetail = translate("canvasPage.upload.processFailed")) => {
                setUploadStatus((current) => (current?.id === id ? { ...current, detail: nextDetail, error: true } : current));
                dismiss(1800);
            },
        };
    }, []);

    const selectInsertedNode = useCallback(
        (nodeId: string, dialog: "open" | "close" | "preserve") => {
            setSelectedNodeIds(new Set([nodeId]));
            setSelectedConnectionId(null);
            if (dialog !== "preserve") setDialogNodeId(dialog === "open" ? nodeId : null);
        },
        [setDialogNodeId, setSelectedConnectionId, setSelectedNodeIds],
    );

    const pendingBindings = useRef(new Set<string>());
    const bindingBatches = useRef(new WeakMap<CanvasMediaGridLayout, { targets: CanvasNodeData[]; saved: Promise<void> }>());
    const bindUpload = useCallback(
        (target: CanvasNodeData, layout?: CanvasMediaGridLayout) => {
            if (!layout || layout.orderedIds.length < 2) return saveCanvasNodeBindings(canvasId, nodesRef.current, [target]);
            const batch = bindingBatches.current.get(layout);
            if (batch) {
                batch.targets.push(target);
                return batch.saved;
            }
            const targets = [target];
            const session = uploadSessionRef.current;
            // 只合并短时间内完成的同批文件，不等待大文件。提交前排除已删除或被替换的节点。
            const saved = new Promise<void>((resolve) => window.setTimeout(resolve, BATCH_BINDING_WINDOW_MS)).then(async () => {
                bindingBatches.current.delete(layout);
                if (!session.active || session.scope !== getActiveUserScope()) return;
                const nodes = nodesRef.current;
                const current = new Map(nodes.map((node) => [node.id, node.metadata]));
                const pending = targets.filter(({ id, metadata }) => metadata?.fileUploadId && current.get(id)?.fileUploadId === metadata.fileUploadId && current.get(id)?.storageKey === metadata.storageKey);
                if (pending.length) await saveCanvasNodeBindings(canvasId, nodes, pending);
            });
            bindingBatches.current.set(layout, { targets, saved });
            return saved;
        },
        [canvasId, nodesRef],
    );
    const persistMediaNode = useCallback(
        async (node: CanvasNodeData, background = false, layout?: CanvasMediaGridLayout): Promise<{ persisted: boolean; syncPending: boolean; bindingStarted?: boolean }> => {
            const scope = getActiveUserScope();
            const session = uploadSessionRef.current;
            let persisted = false;
            try {
                const result = await ensureCanvasNodeAsset({ canvasId, domainProjectId, node, source: "canvas-upload" });
                if (!session.active || scope !== getActiveUserScope()) return { persisted: false, syncPending: true };
                persisted = true;
                const target = { ...node, metadata: { ...node.metadata, assetId: result.assetId } };
                setNodes((current) =>
                    current.map((item) => {
                        if (item.id !== node.id || item.metadata?.fileUploadId !== node.metadata?.fileUploadId) return item;
                        if (item.metadata?.storageKey === node.metadata?.storageKey) return { ...item, metadata: { ...item.metadata, assetId: result.assetId } };
                        if (item.metadata?.fileUpload && (node.metadata?.fileUploadId || (node.metadata?.originalFileName && item.metadata.originalFileName === node.metadata.originalFileName))) {
                            return { ...item, metadata: { ...item.metadata, ...target.metadata } };
                        }
                        return item;
                    }),
                );
                if (!result.syncPending && resourceIdFromStorageKey(node.metadata?.storageKey)) {
                    const uploadId = target.metadata.fileUploadId;
                    const matches = (item: CanvasNodeData) => item.id === target.id && item.metadata?.fileUploadId === uploadId && item.metadata?.storageKey === target.metadata.storageKey;
                    const isCurrent = () => session.active && scope === getActiveUserScope() && nodesRef.current.some(matches);
                    const binding = bindUpload(target, layout).then(() => {
                        if (!session.active || scope !== getActiveUserScope()) return;
                        const live = nodesRef.current.find((item) => item.id === node.id);
                        if (!live) return;
                        if (matches(live)) {
                            setNodes((current) => current.map((item) => (matches(item) ? { ...item, metadata: { ...item.metadata, fileUploadId: undefined, fileUploadBindingPending: undefined } } : item)));
                        } else if (live.metadata?.fileUploadId || live.metadata?.assetId !== target.metadata.assetId || live.metadata?.storageKey !== target.metadata.storageKey) return;
                        updateUploadQueue((current) => current.map((item) => (item.nodeId === node.id && item.uploadId === uploadId ? { ...item, syncPending: undefined, localOnly: undefined, localKey: undefined, error: undefined } : item)));
                    });
                    // 首次上传释放槽位，补绑则等待真实回执，让恢复循环统一控制退避次数。
                    if (background && uploadId) {
                        pendingBindings.current.add(uploadId);
                        void binding
                            .catch((error) => {
                                if (!isCurrent()) return;
                                message.warning(error instanceof Error ? translate("canvasPage.upload.mediaSyncFailedWithReason", { error: error.message }) : translate("canvasPage.upload.mediaSyncFailed"));
                                scheduleUploadRecoveryRef.current?.();
                            })
                            .finally(() => pendingBindings.current.delete(uploadId));
                        return { persisted: true, syncPending: true, bindingStarted: true };
                    }
                    await binding;
                }
                return { persisted: true, syncPending: result.syncPending };
            } catch (error) {
                if (!background) throw error;
                if (session.active && scope === getActiveUserScope()) message.warning(error instanceof Error ? translate("canvasPage.upload.mediaSyncFailedWithReason", { error: error.message }) : translate("canvasPage.upload.mediaSyncFailed"));
                return { persisted, syncPending: persisted || Boolean(node.metadata?.fileUploadBindingPending) };
            }
        },
        [bindUpload, canvasId, domainProjectId, message, nodesRef, setNodes, updateUploadQueue],
    );

    const activeUploadsRef = useRef(new Set<string>());
    const pendingText = useRef(new Map<string, string>());
    const createFileNode = useCallback(
        async (file: File, position: Position, replaceId?: string, options: FileNodeUploadOptions = {}) => {
            const session = uploadSessionRef.current;
            const scope = session.scope;
            const isCurrent = () => session.active && scope === getActiveUserScope();
            if (!isCurrent()) return null;
            const original = replaceId ? nodesRef.current.find((node) => node.id === replaceId) : undefined;
            if (replaceId && (!original || original.metadata?.fileUpload === "queued" || activeUploadsRef.current.has(replaceId))) return null;
            const id = replaceId || options.nodeId || options.quiet?.nodeId || `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const layoutBatch = options.layoutBatch;
            const reserved = layoutBatch ? nodesRef.current.find((node) => node.id === id) : undefined;
            const uploadId = reserved?.metadata?.fileUploadId ?? nanoid();
            if (layoutBatch && !reserved) {
                session.reservedNodeIds.delete(id);
                if (session.previewNodeIds.delete(id)) releaseUploadPreview(id);
                return null;
            }
            if (reserved?.metadata?.fileUpload === "error") {
                session.reservedNodeIds.delete(id);
                options.quiet?.onError?.(reserved.metadata.errorDetails || translate("canvasPage.upload.uploadFailed"));
                return null;
            }
            const batch = options.batch;
            const silent = Boolean(batch || options.quiet);
            activeUploadsRef.current.add(id);
            const stopTracking = trackCanvasUpload(canvasId, id, uploadId, isCurrent, original?.metadata?.fileUploadId);
            const progress = silent ? SILENT_UPLOAD_PROGRESS : startUploadStatus(replaceId ? translate("canvasPage.upload.replaceFile") : translate("canvasPage.upload.uploadFile"), translate("canvasPage.upload.readingFile"), domainProjectId ? 4 : 3);
            const fileType = uploadNodeType(file);
            try {
                if (fileType === CanvasNodeType.Image || fileType === CanvasNodeType.Video) {
                    registerUploadPreview(id, file);
                    session.previewNodeIds.add(id);
                }
                if (layoutBatch) {
                    setNodes((current) => current.map((item) => (item.id === id ? { ...item, metadata: { ...item.metadata, fileUpload: "uploading", fileUploadId: uploadId } } : item)));
                }
                const placeholder = reserved?.type === CanvasNodeType.Image && reserved.metadata?.naturalWidth && reserved.metadata.naturalHeight ? reserved : await createFileUploadPlaceholder(id, file, position);
                if (!isCurrent()) return null;
                if (layoutBatch && !nodesRef.current.some((node) => node.id === id)) return null;
                setNodes((current) => {
                    if (!replaceId && !layoutBatch) return [...current, { ...placeholder, metadata: { ...placeholder.metadata, fileUploadId: uploadId, fileUploadName: file.name } }];
                    let resized = false;
                    const next = current.map<CanvasNodeData>((item) => {
                        if (item.id !== id) return item;
                        const { width, height } = layoutBatch && (item.metadata?.manualSize || item.metadata?.locked || item.metadata?.freeResize) ? item : placeholder;
                        resized = width !== item.width || height !== item.height;
                        return {
                            ...item,
                            width,
                            height,
                            metadata: {
                                ...item.metadata,
                                ...(layoutBatch ? placeholder.metadata : undefined),
                                fileUpload: "uploading",
                                fileUploadErrorCode: undefined,
                                fileUploadId: uploadId,
                                fileUploadName: file.name,
                                fileUploadBindingPending: undefined,
                                fileUploadProgress: undefined,
                                status: undefined,
                                size: undefined,
                                errorDetails: undefined,
                            },
                        };
                    });
                    return layoutBatch && resized ? applyCanvasMediaGridLayout(next, layoutBatch) : next;
                });
                const store = useCanvasStore.getState();
                if (store.openProject(canvasId)) {
                    store.updateProject(canvasId, { nodes: nodesRef.current });
                    store.materializeDraft(canvasId);
                    await flushCanvasStorePersistence();
                }
                if (!isCurrent() || !nodesRef.current.some((node) => node.id === id && node.metadata?.fileUploadId === uploadId)) return null;
                if (!silent && !options.preserveSelection) selectInsertedNode(id, "close");
                let lastPercent: number | undefined;
                let lastPaintAt = 0;
                const onProgress = (loaded: number, total: number) => {
                    if (!isCurrent()) return;
                    const percent = uploadPercent(loaded, total);
                    if (percent === undefined || percent === lastPercent) return;
                    const now = performance.now();
                    if (percent < 100 && now - lastPaintAt < UPLOAD_PROGRESS_PAINT_MS) return;
                    lastPercent = percent;
                    lastPaintAt = now;
                    setNodes((current) => current.map((item) => (item.id === id && item.metadata?.fileUploadId === uploadId ? { ...item, metadata: { ...item.metadata, fileUploadProgress: percent } } : item)));
                    options.quiet?.onProgress?.(percent);
                    progress.update(percent === 100 ? translate("canvasPage.upload.transferred") : translate("canvasPage.upload.uploadedPercent", { percent }), 2);
                };
                progress.update(translate("canvasPage.upload.uploadingAndSyncing"), 2);
                const uploadKey = canvasUploadStorageKey(canvasId, id, placeholder.type, uploadId);
                let remoteUploadError: string | undefined;
                let metadata: CanvasNodeData["metadata"];
                if (placeholder.type === CanvasNodeType.Image) {
                    const naturalSize = { width: placeholder.metadata?.naturalWidth || 0, height: placeholder.metadata?.naturalHeight || 0 };
                    const uploaded = await uploadImage(file, onProgress, naturalSize, uploadKey);
                    remoteUploadError = uploaded.remoteUploadError;
                    metadata = imageMetadata({ ...uploaded, ...naturalSize });
                } else if (placeholder.type === CanvasNodeType.Text) {
                    if (file.size > CANVAS_PAYLOAD_LIMIT) throw canvasSizeError();
                    const content = await file.text();
                    if (!isCurrent()) return null;
                    if (!content.trim()) throw new Error(translate("canvasPage.upload.emptyText"));
                    // 并行上传需把同批尚未回执的正文一起计入画布，避免单份合规但合并后超限。
                    pendingText.current.set(id, content);
                    const projectedNodes = nodesRef.current.map((node) => {
                        const text = pendingText.current.get(node.id);
                        return text === undefined ? node : { ...node, metadata: { ...node.metadata, content: text, prompt: undefined } };
                    });
                    assertCanvasPayloadFits({ ...store.openProject(canvasId), nodes: projectedNodes });
                    const uploaded = await uploadMediaFile(file, "file", onProgress, uploadKey);
                    remoteUploadError = uploaded.remoteUploadError;
                    metadata = { content, prompt: undefined, storageKey: uploaded.storageKey, mimeType: file.type || "text/plain", bytes: file.size, status: "success" };
                } else {
                    const media = await uploadMediaFile(file, placeholder.type === CanvasNodeType.Video ? "video" : "audio", onProgress, uploadKey);
                    remoteUploadError = media.remoteUploadError;
                    metadata = placeholder.type === CanvasNodeType.Video ? videoMetadata(media) : audioMetadata(media);
                }
                if (!isCurrent()) return null;
                progress.update(translate("canvasPage.upload.updatingNode"), 3);
                const currentNode = nodesRef.current.find((item) => item.id === id);
                if (!currentNode || currentNode.metadata?.fileUploadId !== uploadId) {
                    progress.done(translate("canvasPage.upload.placeholderRemoved"));
                    return null;
                }
                const originalFileName = original?.metadata?.originalFileName;
                const hasOriginalFileTitle = typeof originalFileName === "string" && originalFileName.length > 0 && (currentNode.title === originalFileName || currentNode.title === audioUploadTitleFromFileName(originalFileName));
                const useUploadedTitle = replaceId && currentNode.title === original?.title && (placeholder.type !== CanvasNodeType.Audio || hasOriginalFileTitle);
                const uploadedNode: CanvasNodeData = {
                    ...currentNode,
                    type: placeholder.type,
                    title: useUploadedTitle ? placeholder.title : currentNode.title,
                    metadata: {
                        ...currentNode.metadata,
                        ...metadata,
                        originalFileName: file.name,
                        fileUploadId: uploadId,
                        fileUploadName: undefined,
                        fileUploadBindingPending: Boolean(resourceIdFromStorageKey(metadata.storageKey)) || undefined,
                        fileUpload: undefined,
                        fileUploadErrorCode: undefined,
                        fileUploadProgress: undefined,
                        errorDetails: undefined,
                        producedModel: undefined,
                        producedModelCandidate: undefined,
                        ...(replaceId
                            ? {
                                  assetId: undefined,
                                  taskId: undefined,
                                  taskClientOperationId: undefined,
                                  serverDelivery: undefined,
                                  freeResize: false,
                                  isBatchRoot: undefined,
                                  batchRootId: undefined,
                                  batchChildIds: undefined,
                                  batchFailedCount: undefined,
                                  batchUsesReferenceImages: undefined,
                                  generationType: undefined,
                                  generationResultPlacement: undefined,
                                  copiedFromNodeId: undefined,
                                  versionOfNodeId: undefined,
                                  model: undefined,
                                  size: undefined,
                                  quality: undefined,
                                  transparentBackground: undefined,
                                  count: undefined,
                                  references: undefined,
                                  primaryImageId: undefined,
                                  imageBatchExpanded: undefined,
                                  richText: undefined,
                                  composerContent: undefined,
                              }
                            : {}),
                    },
                };
                const recorded = replaceId ? recordReplacedMediaVersion(original, uploadedNode, "upload") : uploadedNode;
                const node = replaceId ? await availableReplacementHistory(recorded) : recorded;
                if (!isCurrent()) return null;
                if (node !== recorded) message.warning(translate("canvasPage.upload.missingLocalVersion"));
                if (node.type === CanvasNodeType.Image && metadata.storageKey) finishImageUploadPreview(id, metadata.storageKey);
                setNodes((current) => current.map((item) => (item.id === id && item.metadata?.fileUploadId === uploadId ? { ...item, title: node.title, type: node.type, metadata: node.metadata } : item)));
                if (domainProjectId) progress.update(translate("canvasPage.upload.writingProjectAssets"), 4);
                const persisted = await persistMediaNode(node, true, layoutBatch);
                if (!isCurrent()) return null;
                const localOnly = metadata.storageKey && !resourceIdFromStorageKey(metadata.storageKey);
                const syncPending = persisted.bindingStarted ? nodesRef.current.some((item) => item.id === id && item.metadata?.fileUploadId === uploadId && item.metadata.fileUploadBindingPending) : persisted.syncPending;
                if (localOnly || !persisted.persisted || (persisted.syncPending && !persisted.bindingStarted)) scheduleUploadRecoveryRef.current?.();
                if (!localOnly && (!persisted.persisted || syncPending)) {
                    batch?.onSyncPending();
                    options.quiet?.onSyncPending?.();
                }
                const pendingLabel = domainProjectId ? translate("canvasPage.upload.projectAssetsSyncing") : translate("canvasPage.upload.cloudAssetsSyncing");
                progress.done(
                    localOnly
                        ? translate("canvasPage.upload.savedLocalOnly")
                        : syncPending
                          ? translate("canvasPage.upload.addedSyncing", { status: pendingLabel })
                          : persisted.persisted
                            ? translate("canvasPage.upload.added")
                            : translate("canvasPage.upload.addedProjectRetry"),
                );
                if (localOnly) {
                    if (batch) batch.onLocalOnly();
                    else if (options.quiet?.onLocalOnly) options.quiet.onLocalOnly(uploadKey, remoteUploadError);
                    else if (!options.quiet) message.warning([translate("canvasPage.upload.fileSavedLocalOnly"), remoteUploadError].filter(Boolean).join(" · "));
                }
                return id;
            } catch (error) {
                if (!isCurrent()) return null;
                const details = error instanceof Error ? error.message : translate("canvasPage.upload.uploadFailed");
                setNodes((current) =>
                    current.map((item) =>
                        item.id !== id || item.metadata?.fileUploadId !== uploadId
                            ? item
                            : original?.metadata?.content
                              ? {
                                    ...item,
                                    width: original.width,
                                    height: original.height,
                                    metadata: original.metadata,
                                }
                              : { ...item, metadata: { ...item.metadata, fileUpload: "error", fileUploadProgress: undefined, errorDetails: details } },
                    ),
                );
                progress.fail(details);
                // 批量上传的失败原因留在各自节点上，并由批量汇总提示数量，避免逐个弹错。
                if (!silent) message.error(details);
                options.quiet?.onError?.(details);
                scheduleUploadRecoveryRef.current?.();
                return null;
            } finally {
                stopTracking();
                pendingText.current.delete(id);
                session.reservedNodeIds.delete(id);
                activeUploadsRef.current.delete(id);
                if (session.previewNodeIds.delete(id)) releaseUploadPreview(id);
            }
        },
        [canvasId, domainProjectId, message, nodesRef, persistMediaNode, selectInsertedNode, setNodes, startUploadStatus],
    );

    useEffect(() => {
        if (!uploadRecoveryReady) return;
        const controller = new AbortController();
        const scope = getActiveUserScope();
        const session = uploadSessionRef.current;
        const isCurrent = () => !controller.signal.aborted && session.active && scope === getActiveUserScope();
        let running = false;
        let timer: number | undefined;
        let retryCount = 0;
        let resumeRequested = false;
        const retryDelays = [1500, 3000, 6000, 12000, 24000];

        const recover = async () => {
            if (running || !isCurrent() || !hasRemoteUserDataSyncSession()) return;
            window.clearTimeout(timer);
            const candidates = nodesRef.current.filter((node) => {
                if (session.reservedNodeIds.has(node.id) || activeUploadsRef.current.has(node.id)) return false;
                if (node.metadata?.fileUploadId && pendingBindings.current.has(node.metadata.fileUploadId)) return false;
                if (node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio && node.type !== CanvasNodeType.Text) return false;
                const metadata = node.metadata;
                return Boolean(
                    metadata?.fileUploadBindingPending || metadata?.fileUploadId || metadata?.fileUpload === "uploading" || metadata?.fileUpload === "queued" || (metadata?.fileUpload === "error" && metadata.fileUploadErrorCode === "interrupted"),
                );
            });
            if (!candidates.length) return;
            running = true;
            let pending = false;
            let lastError: unknown;
            const handleFailure = (error: unknown) => {
                if (!isCurrent()) return;
                lastError = error;
                if (!(error instanceof ApiError) || error.retryable || error.status === undefined) pending = true;
            };
            const needsBinding = (node: CanvasNodeData) => Boolean(node.metadata?.fileUploadId || node.metadata?.fileUploadBindingPending) && !node.metadata?.fileUpload && Boolean(resourceIdFromStorageKey(node.metadata?.storageKey));
            const bind = async (node: CanvasNodeData) => {
                activeUploadsRef.current.add(node.id);
                const stopTracking = trackCanvasUpload(canvasId, node.id, node.metadata?.fileUploadId, isCurrent);
                try {
                    const persisted = await persistMediaNode(node);
                    pending ||= persisted.syncPending;
                } catch (error) {
                    handleFailure(error);
                } finally {
                    stopTracking();
                    activeUploadsRef.current.delete(node.id);
                }
            };
            try {
                for (let start = 0; start < candidates.length; start += 100) {
                    const batch = candidates.slice(start, start + 100);
                    const results = await recoverCanvasUploads(
                        canvasId,
                        batch.map((node) => ({ nodeId: node.id, nodeType: node.type, uploadId: node.metadata?.fileUploadId })),
                        controller.signal,
                    ).catch(handleFailure);
                    if (!isCurrent()) return;
                    if (!results) continue;
                    // 关页时原件可能已到达，素材 PUT 也可能已成功。先读全批回执，避免首个节点保存时给其余节点另建素材。
                    const assetIds = results.flatMap((result) => (result.state === "ready" && result.assetId ? [result.assetId] : []));
                    if (assetIds.length) await loadAssetsForUse(assetIds, { refresh: true });
                    if (!isCurrent()) return;
                    const byId = new Map(results.map((result) => [result.nodeId, result]));
                    for (const candidate of batch) {
                        const findCurrent = () =>
                            nodesRef.current.find((node) => {
                                if (node.id !== candidate.id || node.type !== candidate.type || node.metadata?.fileUploadId !== candidate.metadata?.fileUploadId) return false;
                                return Boolean(
                                    node.metadata?.fileUploadId ||
                                    (needsBinding(node) && node.metadata?.storageKey === candidate.metadata?.storageKey) ||
                                    (node.metadata?.fileUpload && node.metadata.originalFileName === candidate.metadata?.originalFileName),
                                );
                            });
                        const original = findCurrent();
                        if (!original || activeUploadsRef.current.has(original.id)) continue;
                        const result = byId.get(original.id);
                        if (!result) {
                            if (needsBinding(original)) {
                                await bind(original);
                                continue;
                            }
                            if (original.metadata?.fileUploadId && (original.metadata.fileUpload === "uploading" || isLocalStorageKey(original.metadata.storageKey || "")) && retryCount < retryDelays.length) {
                                pending = true;
                            } else if (original.metadata?.fileUpload) {
                                setNodes((current) => current.map((node) => (node === original ? interruptFileUpload(node) : node)));
                            }
                            continue;
                        }
                        if (result.state === "pending") {
                            pending = true;
                            if (original.metadata?.fileUpload === "uploading" && original.metadata.fileUploadProgress !== 100) {
                                setNodes((current) => current.map((node) => (node === original ? { ...node, metadata: { ...node.metadata, fileUploadProgress: 100 } } : node)));
                            }
                            continue;
                        }
                        const key = resourceStorageKey(result.resource.id);
                        if (original.metadata?.storageKey && original.metadata.storageKey !== key && !original.metadata.fileUpload && !isLocalStorageKey(original.metadata.storageKey)) continue;
                        try {
                            const recovered = await restoreCanvasUploadResource(canvasId, original, result);
                            if (!isCurrent()) return;
                            const live = findCurrent();
                            if (!live || activeUploadsRef.current.has(original.id)) continue;
                            if (live !== original) {
                                pending = true;
                                continue;
                            }
                            setNodes((current) => current.map((item) => (item === original ? recovered : item)));
                            await bind(recovered);
                        } catch (error) {
                            handleFailure(error);
                        }
                    }
                }
            } catch (error) {
                handleFailure(error);
            } finally {
                running = false;
                if (isCurrent()) {
                    if (resumeRequested) {
                        resumeRequested = false;
                        void recover();
                    } else if (pending && retryCount < retryDelays.length) {
                        timer = window.setTimeout(recover, retryDelays[retryCount++]);
                    } else if (lastError || pending) {
                        message.warning(lastError instanceof Error ? translate("canvasPage.upload.mediaSyncFailedWithReason", { error: lastError.message }) : translate("canvasPage.upload.mediaSyncFailed"));
                    }
                }
            }
        };

        const resume = () => {
            retryCount = 0;
            if (running) {
                resumeRequested = true;
                return;
            }
            void recover();
        };
        resumeUploadRecoveryRef.current = resume;
        scheduleUploadRecoveryRef.current = () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(resume, retryDelays[0]);
        };
        const unsubscribe = subscribeRemoteUserDataReady(resume);
        window.addEventListener("online", resume);
        return () => {
            controller.abort();
            window.clearTimeout(timer);
            scheduleUploadRecoveryRef.current = undefined;
            resumeUploadRecoveryRef.current = undefined;
            window.removeEventListener("online", resume);
            unsubscribe();
        };
    }, [canvasId, message, nodesRef, persistMediaNode, setNodes, updateUploadQueue, uploadRecoveryReady, uploadScope]);

    // quiet：Agent 输入框拖入素材时不改选区；返回新节点 ID，失败返回 null。
    const createImageAssetNode = useCallback(
        async (asset: ImageAsset, position?: Position, options: { quiet?: boolean } = {}) => {
            const session = uploadSessionRef.current;
            const scope = getActiveUserScope();
            try {
                const content = asset.data.storageKey ? await resolveImageUrl(asset.data.storageKey, asset.data.dataUrl || asset.coverUrl) : asset.data.dataUrl || asset.coverUrl;
                if (!session.active || scope !== getActiveUserScope()) return null;
                if (!content) {
                    message.error(translate("canvasPage.upload.assetImageUnavailable"));
                    return null;
                }
                const size = fitImageNodeSize(asset.data.width || NODE_DEFAULT_SIZE[CanvasNodeType.Image].width, asset.data.height || NODE_DEFAULT_SIZE[CanvasNodeType.Image].height);
                const center = position || getCanvasCenter();
                const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const node: CanvasNodeData = {
                    id,
                    type: CanvasNodeType.Image,
                    title: asset.title || translate("canvasPage.upload.assetImage"),
                    position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
                    width: size.width,
                    height: size.height,
                    metadata: {
                        content,
                        storageKey: asset.data.storageKey,
                        status: NODE_STATUS_SUCCESS,
                        naturalWidth: asset.data.width,
                        naturalHeight: asset.data.height,
                        bytes: asset.data.bytes || getDataUrlByteSize(content.startsWith("data:") ? content : ""),
                        mimeType: asset.data.mimeType || "image/png",
                        prompt: typeof asset.metadata?.prompt === "string" ? asset.metadata.prompt : asset.title,
                        assetId: asset.id,
                        assetTags: asset.tags || [],
                        originalFileName: typeof asset.metadata?.originalFileName === "string" ? asset.metadata.originalFileName : undefined,
                    },
                };
                setNodes((current) => [...current, node]);
                if (!options.quiet) selectInsertedNode(id, "close");
                return id;
            } catch (error) {
                message.error(error instanceof Error ? error.message : translate("canvasPage.upload.assetImageReadFailed"));
                return null;
            }
        },
        [getCanvasCenter, message, selectInsertedNode, setNodes],
    );

    const createTextNodeFromClipboard = useCallback(
        (text: string, position?: Position) => {
            const trimmed = text.trim();
            if (!trimmed) return false;
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, position || getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || translate("canvasPage.upload.clipboardText"),
            };
            setNodes((current) => [...current, node]);
            selectInsertedNode(node.id, "open");
            setContextMenu(null);
            return true;
        },
        [getCanvasCenter, selectInsertedNode, setContextMenu, setNodes],
    );

    const handleProjectChapterInsert = useCallback(
        async (chapter: CanvasProjectChapterPayload, position?: Position) => {
            let sourceText = chapter.sourceText;
            if (sourceText === undefined) {
                try {
                    sourceText = (await getProjectUnit(chapter.projectId, chapter.id)).unit.sourceText;
                } catch (error) {
                    message.error(error instanceof Error ? translate("canvasPage.upload.chapterReadFailedWithReason", { error: error.message }) : translate("canvasPage.upload.chapterReadFailed"));
                    return;
                }
            }
            const content = htmlToPlainText(sourceText);
            const node = createCanvasNode(CanvasNodeType.Text, position || getCanvasCenter(), {
                content,
                prompt: content,
                status: NODE_STATUS_SUCCESS,
                workflowKind: "free",
                workflowTitle: translate("canvasPage.upload.projectChapter"),
                workflowDescription: translate("canvasPage.upload.chapterNumber", { index: chapter.position + 1 }),
                chapterId: chapter.id,
                chapterTitle: chapter.title,
                fontSize: 14,
            });
            node.title = translate("canvasPage.upload.chapterTitle", { title: chapter.title });
            node.width = 460;
            node.height = 280;
            setNodes((current) => [...current, node]);
            selectInsertedNode(node.id, "preserve");
            setContextMenu(null);
            message.success(translate("canvasPage.upload.chapterAdded", { title: chapter.title }));
        },
        [getCanvasCenter, message, selectInsertedNode, setContextMenu, setNodes],
    );

    const releaseQueuedNode = useCallback(({ nodeId, layoutBatch }: QueuedCanvasUpload) => {
        const session = uploadSessionRef.current;
        if (session.reservedNodeIds.delete(nodeId) && session.previewNodeIds.delete(nodeId)) releaseUploadPreview(nodeId);
        layoutBatch.orderedIds = layoutBatch.orderedIds.filter((id) => id !== nodeId);
        layoutBatch.autoPositions.delete(nodeId);
    }, []);

    const reconcileUploadQueue = useCallback(() => {
        const queue = uploadQueueRef.current;
        if (!queue.length) return;
        const live = new Map(nodesRef.current.map((node) => [node.id, node]));
        const remaining = queue.filter((item) => {
            // 量尺寸时还没有占位节点。落位后删除、撤销或换文件都应使旧重试失效。
            if (!item.placed) return true;
            const node = live.get(item.nodeId);
            if (node) {
                if (node.metadata?.fileUpload === "uploading" && activeUploadsRef.current.has(node.id)) return true;
                const sameUpload = node.metadata?.fileUploadId === item.uploadId;
                if (item.status === "error") {
                    if (sameUpload && node.metadata?.fileUpload === "error") return true;
                } else if (item.status !== "done" || (!item.localOnly && !item.syncPending) || sameUpload) return true;
            }
            releaseQueuedNode(item);
            return false;
        });
        if (remaining.length === queue.length) return;
        updateUploadQueue(() => remaining);
        if (!remaining.length) uploadBatchLayoutRef.current = null;
    }, [nodesRef, releaseQueuedNode, updateUploadQueue]);

    useEffect(reconcileUploadQueue, [nodes, reconcileUploadQueue]);

    const pumpUploadQueue = useCallback(
        function pump() {
            const session = uploadSessionRef.current;
            const isCurrent = () => session.active && session.scope === getActiveUserScope();
            if (!isCurrent()) return;

            while (uploadQueueWorkersRef.current < BATCH_UPLOAD_CONCURRENCY) {
                const nextItem = uploadQueueRef.current.find((item) => item.status === "queued");
                if (!nextItem?.placed) break;
                const { nodeId, layoutBatch } = nextItem;
                // 重传沿用原上传标识。已经同步或被替换的节点不能被旧队列中的文件覆盖。
                if (nextItem.localKey && !nodesRef.current.some((node) => node.id === nodeId && node.metadata?.fileUploadId === nextItem.uploadId && node.metadata?.storageKey === nextItem.localKey)) {
                    updateUploadQueue((current) => current.filter((item) => item.id !== nextItem.id));
                    continue;
                }
                uploadQueueWorkersRef.current += 1;
                updateUploadQueue((current) => current.map((entry) => (entry.id === nextItem.id ? { ...entry, status: "uploading", percent: 0, localOnly: undefined, error: undefined } : entry)));

                void (async () => {
                    let errorDetails: string | undefined;
                    let localKey: string | undefined;
                    let syncPending = false;
                    try {
                        const createdId = await createFileNode(nextItem.file, nextItem.position, undefined, {
                            preserveSelection: true,
                            layoutBatch,
                            quiet: {
                                nodeId,
                                onProgress: (percent) => {
                                    if (!isCurrent()) return;
                                    updateUploadQueue((current) => current.map((entry) => (entry.id === nextItem.id && entry.status === "uploading" ? { ...entry, percent } : entry)));
                                },
                                onLocalOnly: (key, reason) => {
                                    localKey = key;
                                    errorDetails = reason;
                                },
                                onSyncPending: () => {
                                    syncPending = true;
                                },
                                onError: (details) => {
                                    errorDetails = details;
                                },
                            },
                        });
                        if (!isCurrent()) return;
                        const metadata = nodesRef.current.find((node) => node.id === nodeId)?.metadata;
                        if (createdId) {
                            if (syncPending && !metadata?.fileUploadBindingPending) syncPending = false;
                            updateUploadQueue((current) =>
                                current.map((entry) => (entry.id === nextItem.id ? { ...entry, status: "done", uploadId: metadata?.fileUploadId, percent: 100, localOnly: Boolean(localKey), localKey, syncPending, error: errorDetails } : entry)),
                            );
                        } else {
                            if (metadata?.fileUpload !== "error") {
                                updateUploadQueue((current) => current.filter((entry) => entry.id !== nextItem.id));
                            } else {
                                updateUploadQueue((current) =>
                                    current.map((entry) => (entry.id === nextItem.id ? { ...entry, status: "error", uploadId: metadata.fileUploadId, percent: undefined, error: errorDetails || translate("canvasPage.upload.uploadFailed") } : entry)),
                                );
                            }
                        }
                    } finally {
                        if (isCurrent()) {
                            uploadQueueWorkersRef.current = Math.max(0, uploadQueueWorkersRef.current - 1);
                            if (uploadQueueRef.current.some((item) => item.status === "queued")) {
                                pump();
                            } else if (uploadQueueWorkersRef.current === 0) {
                                const snapshot = uploadQueueRef.current;
                                if (!uploadModalOpenRef.current && snapshot.length) {
                                    const doneCount = snapshot.filter((item) => item.status === "done" && nodesRef.current.some((node) => node.id === item.nodeId)).length;
                                    const failedCount = snapshot.filter((item) => item.status === "error").length;
                                    const localCount = snapshot.filter((item) => item.status === "done" && item.localOnly).length;
                                    if (!doneCount && failedCount) {
                                        message.error(translate("canvasPage.upload.allFailed"));
                                    } else if (failedCount) {
                                        message.warning(translate("canvasPage.upload.addedFilesPartial", { count: doneCount, failed: failedCount }));
                                    } else if (localCount) {
                                        message.warning(translate("canvasPage.upload.addedFilesLocal", { count: doneCount, local: localCount }));
                                    } else if (snapshot.some((item) => item.syncPending)) {
                                        message.warning(translate("canvasPage.upload.cloudAssetsSyncing"));
                                    } else if (doneCount) {
                                        message.success(translate("canvasPage.upload.addedFilesToCanvas", { count: doneCount }));
                                    }
                                }
                            }
                        }
                    }
                })();
            }
        },
        [createFileNode, message, nodesRef, updateUploadQueue],
    );

    const enqueueUploadFiles = useCallback(
        (files: File[]) => {
            const supported: File[] = [];
            const unsupported: File[] = [];
            for (const file of files) {
                if (uploadNodeType(file)) supported.push(file);
                else unsupported.push(file);
            }
            if (unsupported.length === 1) {
                message.warning(translate("canvasPage.upload.unsupportedFile", { name: unsupported[0].name }));
            } else if (unsupported.length > 1) {
                message.warning(translate("canvasPage.upload.unsupportedFiles", { count: unsupported.length }));
            }
            if (!supported.length) return;
            const origin = uploadBatchLayoutRef.current?.origin ?? (uploadTargetRef.current?.position || getCanvasCenter());
            const layoutBatch = uploadBatchLayoutRef.current ?? createCanvasMediaGridLayout(origin);
            uploadBatchLayoutRef.current = layoutBatch;
            const stamp = Date.now();
            const added: QueuedCanvasUpload[] = supported.map((file, index) => {
                const nodeId = `upload-${stamp}-${Math.random().toString(36).slice(2, 7)}-${index}`;
                return {
                    id: `queue-${stamp}-${Math.random().toString(36).slice(2, 8)}-${index}`,
                    file,
                    position: origin,
                    nodeId,
                    layoutBatch,
                    placed: false,
                    status: "queued",
                };
            });
            updateUploadQueue((current) => [...current, ...added]);
            const session = uploadSessionRef.current;
            const scope = getActiveUserScope();
            const isCurrent = () => session.active && scope === getActiveUserScope();
            session.pendingPlacement = session.pendingPlacement.then(async () => {
                if (!isCurrent()) return;
                const queuedBeforePreparation = new Set(uploadQueueRef.current.map((item) => item.nodeId));
                const prepared = await prepareUploadBatch(
                    added.filter((item) => queuedBeforePreparation.has(item.nodeId)),
                    origin,
                );
                if (!isCurrent()) return;
                const queuedIds = new Set(uploadQueueRef.current.map((item) => item.nodeId));
                const remaining = prepared.filter(({ node }) => queuedIds.has(node.id));
                placeUploadBatch(remaining, layoutBatch);
                const placedIds = new Set(remaining.map(({ node }) => node.id));
                updateUploadQueue((current) => current.map((item) => (placedIds.has(item.nodeId) ? { ...item, placed: true } : item)));
                pumpUploadQueue();
            });
        },
        [getCanvasCenter, message, placeUploadBatch, pumpUploadQueue, updateUploadQueue],
    );

    const removeUploadQueueItem = useCallback(
        (id: string) => {
            reconcileUploadQueue();
            const target = uploadQueueRef.current.find((item) => item.id === id);
            if (!target || target.status === "uploading") return;
            const next = updateUploadQueue((current) => current.filter((item) => item.id !== id));
            if (target.status !== "done") {
                const { nodeId } = target;
                releaseQueuedNode(target);
                setNodes((current) => current.filter((node) => !(node.id === nodeId && node.metadata?.fileUpload && !node.metadata.content)));
            }
            if (next.length === 0) {
                uploadBatchLayoutRef.current = null;
            }
        },
        [reconcileUploadQueue, releaseQueuedNode, setNodes, updateUploadQueue],
    );

    const retryUploadQueue = useCallback(
        (id?: string) => {
            reconcileUploadQueue();
            const retrying = uploadQueueRef.current.filter((item) => (item.status === "error" || (item.status === "done" && item.localOnly)) && (!id || item.id === id) && !activeUploadsRef.current.has(item.nodeId));
            if (!retrying.length) return;
            const retryIds = new Set(retrying.map((item) => item.nodeId));
            setNodes((current) => current.map((node) => (retryIds.has(node.id) && node.metadata?.fileUpload === "error" ? { ...node, metadata: { ...node.metadata, fileUpload: "queued", fileUploadErrorCode: undefined, errorDetails: undefined } } : node)));
            updateUploadQueue((current) => current.map((item) => (retryIds.has(item.nodeId) ? { ...item, status: "queued", percent: undefined, error: undefined } : item)));
            pumpUploadQueue();
        },
        [pumpUploadQueue, reconcileUploadQueue, setNodes, updateUploadQueue],
    );

    const clearCompletedUploadQueue = useCallback(() => {
        const next = updateUploadQueue((current) => current.filter((item) => item.status !== "done" || item.syncPending || item.localOnly));
        if (next.length === 0) {
            uploadBatchLayoutRef.current = createCanvasMediaGridLayout(getCanvasCenter());
        }
    }, [getCanvasCenter, updateUploadQueue]);

    const handleUploadRequest = useCallback(
        (nodeId?: string, position?: Position, options?: Pick<FileNodeUploadOptions, "preserveSelection">) => {
            uploadTargetRef.current = { nodeId, position, ...options };
            if (!nodeId) {
                const hasActiveOrFailed = uploadQueueRef.current.some((item) => item.status !== "done" || item.syncPending || item.localOnly);
                if (!hasActiveOrFailed) {
                    updateUploadQueue(() => []);
                    uploadBatchLayoutRef.current = createCanvasMediaGridLayout(position || getCanvasCenter());
                } else if (position) {
                    uploadBatchLayoutRef.current = createCanvasMediaGridLayout(position);
                }
                uploadModalOpenRef.current = true;
                setUploadModalOpen(true);
                return;
            }
            const target = nodeId ? nodesRef.current.find((node) => node.id === nodeId) : null;
            if (imageInputRef.current) {
                imageInputRef.current.accept =
                    target?.type === CanvasNodeType.Image
                        ? "image/*"
                        : target?.type === CanvasNodeType.Video
                          ? "video/*"
                          : target?.type === CanvasNodeType.Audio
                            ? "audio/*,.mp3,.wav"
                            : target?.type === CanvasNodeType.Text
                              ? "text/plain,text/markdown,.txt,.md,.markdown"
                              : CANVAS_UPLOAD_ACCEPT;
            }
            imageInputRef.current?.click();
        },
        [getCanvasCenter, nodesRef, updateUploadQueue],
    );

    const retryUploadRecovery = useCallback(() => {
        const session = uploadSessionRef.current;
        reconcileUploadQueue();
        if (uploadQueueRef.current.some((item) => item.status === "error")) handleUploadRequest();
        else {
            const failed = nodesRef.current.find((node) => node.metadata?.fileUpload === "error");
            if (failed) handleUploadRequest(failed.id);
        }
        if (!hasRemoteUserDataSyncSession()) return;
        if (nodesRef.current.some((node) => node.metadata?.fileUploadId && isLocalStorageKey(node.metadata.storageKey || ""))) {
            void saveRemoteUserDataNow(canvasId)
                .catch((error) => {
                    if (session.active && session.scope === getActiveUserScope()) message.warning(error instanceof Error ? error.message : translate("canvasPage.upload.mediaSyncFailed"));
                })
                .finally(() => {
                    if (session.active && session.scope === getActiveUserScope()) resumeUploadRecoveryRef.current?.();
                });
        } else resumeUploadRecoveryRef.current?.();
    }, [canvasId, handleUploadRequest, message, nodesRef, reconcileUploadQueue]);

    const closeUploadModal = useCallback(() => {
        uploadTargetRef.current = null;
        uploadModalOpenRef.current = false;
        setUploadModalOpen(false);
    }, []);

    const handleUploadFiles = useCallback(
        async (files: File[], position?: Position) => {
            const supportedFiles = files.filter((file) => uploadNodeType(file));
            if (!supportedFiles.length) {
                message.warning(translate("canvasPage.upload.selectSupportedFiles"));
                return false;
            }
            const center = position ?? uploadTargetRef.current?.position ?? getCanvasCenter();
            const total = supportedFiles.length;
            const stamp = Date.now();
            const orderedIds = supportedFiles.map((_, index) => `upload-${stamp}-${Math.random().toString(36).slice(2, 7)}-${index}`);
            const layoutBatch = createCanvasMediaGridLayout(center);
            // 单个文件沿用逐步进度；多个文件改为有限并发，整体进度按已完成数量展示。
            const progress = total > 1 ? startUploadStatus(translate("canvasPage.upload.uploadingFiles", { count: total }), translate("canvasPage.upload.completedCount", { done: 0, total }), total, 0) : null;
            const session = uploadSessionRef.current;
            const scope = getActiveUserScope();
            const prepared = await prepareUploadBatch(
                supportedFiles.map((file, index) => ({ nodeId: orderedIds[index], file })),
                center,
            );
            if (!session.active || scope !== getActiveUserScope()) return false;
            placeUploadBatch(prepared, layoutBatch);
            const results: Array<string | null> = new Array(total).fill(null);
            let nextIndex = 0;
            let settled = 0;
            let localOnlyCount = 0;
            let syncPendingCount = 0;
            const batch = progress
                ? {
                      onLocalOnly: () => {
                          localOnlyCount += 1;
                      },
                      onSyncPending: () => {
                          syncPendingCount += 1;
                      },
                  }
                : undefined;
            const worker = async () => {
                while (nextIndex < total) {
                    if (!session.active || scope !== getActiveUserScope()) return;
                    const index = nextIndex;
                    nextIndex += 1;
                    results[index] = await createFileNode(supportedFiles[index], center, undefined, { nodeId: orderedIds[index], layoutBatch, batch });
                    if (!session.active || scope !== getActiveUserScope()) return;
                    settled += 1;
                    progress?.update(translate("canvasPage.upload.completedCount", { done: settled, total }), settled);
                }
            };
            await Promise.all(Array.from({ length: Math.min(BATCH_UPLOAD_CONCURRENCY, total) }, worker));
            if (!session.active || scope !== getActiveUserScope()) return false;
            const createdIds = results.filter((id): id is string => Boolean(id));
            if (!createdIds.length) {
                progress?.fail(translate("canvasPage.upload.allFailed"));
                return false;
            }
            const failedCount = total - createdIds.length;
            progress?.done(
                failedCount
                    ? translate("canvasPage.upload.addedPartial", { count: createdIds.length, failed: failedCount })
                    : syncPendingCount
                      ? translate("canvasPage.upload.cloudAssetsSyncing")
                      : translate("canvasPage.upload.addedFiles", { count: createdIds.length }),
            );
            if (failedCount) message.warning(translate("canvasPage.upload.addedFilesPartial", { count: createdIds.length, failed: failedCount }));
            else if (localOnlyCount) message.warning(translate("canvasPage.upload.addedFilesLocal", { count: createdIds.length, local: localOnlyCount }));
            else if (syncPendingCount) message.warning(translate("canvasPage.upload.cloudAssetsSyncing"));
            else message.success(translate("canvasPage.upload.addedFilesToCanvas", { count: createdIds.length }));
            return true;
        },
        [createFileNode, getCanvasCenter, message, placeUploadBatch, startUploadStatus],
    );

    const replaceNodeMedia = useCallback(
        async (nodeId: string, file: File, options?: Pick<FileNodeUploadOptions, "preserveSelection">) => {
            const currentNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!currentNode || !uploadNodeType(file)) return false;
            const typedNode = [CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text].includes(currentNode.type as CanvasNodeType);
            if (typedNode && uploadNodeType(file) !== currentNode.type) return false;
            return Boolean(await createFileNode(file, currentNode.position, nodeId, options));
        },
        [createFileNode, nodesRef],
    );

    const pasteSystemClipboard = useCallback(
        async (position?: Position, clipboardEvent?: ClipboardEvent | null) => {
            const isNodeMarker = (value: string) => {
                const trimmed = value.trim();
                return trimmed.startsWith("open-ai-canvas-nodes:") || trimmed.startsWith("open-ai-canvas-nodes-json:");
            };
            const pasteImageFile = async (file: File) => {
                const selected = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
                if (selected.length === 1 && selected[0].type === CanvasNodeType.Image) {
                    if (await replaceNodeMedia(selected[0].id, file)) message.success(translate("canvasPage.upload.replacedFromClipboard"));
                    return true;
                }
                const inserted = await createFileNode(file, position || getCanvasCenter());
                if (inserted) message.success(translate("canvasPage.upload.imageFromClipboard"));
                return Boolean(inserted);
            };

            const pasteImages = (files: File[]) => (files.length > 1 ? handleUploadFiles(files, position) : pasteImageFile(files[0]));

            // 1) paste 事件里的图片文件（截图/资源管理器复制）优先。
            const clipboard = clipboardEvent?.clipboardData;
            const clipboardFiles = Array.from(clipboard?.files || []).filter((file) => file.type.startsWith("image/"));
            const filesFromEvent = clipboardFiles.length
                ? clipboardFiles
                : Array.from(clipboard?.items || []).flatMap((item) => {
                      const file = item.kind === "file" && item.type.startsWith("image/") ? item.getAsFile() : null;
                      return file ? [file] : [];
                  });
            if (filesFromEvent.length) return pasteImages(filesFromEvent);

            // 2) 若系统文本是节点标记，说明最近一次复制是画布节点，不要再读旧图片。
            const eventText = clipboard?.getData("text/plain") || "";
            if (isNodeMarker(eventText)) return false;

            // 3) 异步读系统剪贴板：有图片才导入；若文本是节点标记则让位给节点粘贴。
            if (navigator.clipboard?.read) {
                try {
                    const items = await navigator.clipboard.read();
                    const textItem = items.find((item) => item.types.includes("text/plain"));
                    if (textItem) {
                        const textBlob = await textItem.getType("text/plain");
                        const text = await textBlob.text();
                        if (isNodeMarker(text)) return false;
                    }
                    const images = items.flatMap((item) => {
                        const type = item.types.find((value) => value.startsWith("image/"));
                        return type ? [{ item, type }] : [];
                    });
                    if (images.length) {
                        const files = await Promise.all(
                            images.map(async ({ item, type }, index) => {
                                const blob = await item.getType(type);
                                const name = images.length === 1 ? "clipboard-image.png" : `clipboard-image-${index + 1}.png`;
                                return new File([blob], name, { type });
                            }),
                        );
                        return pasteImages(files);
                    }
                } catch {
                    // 无权限时继续文本分支。
                }
            }

            try {
                const text = eventText || (navigator.clipboard?.readText ? await navigator.clipboard.readText() : "");
                if (isNodeMarker(text)) return false;
                if (createTextNodeFromClipboard(text, position)) {
                    message.success(translate("canvasPage.upload.textFromClipboard"));
                    return true;
                }
            } catch {
                // ignore
            }
            return false;
        },
        [createFileNode, createTextNodeFromClipboard, getCanvasCenter, handleUploadFiles, message, nodesRef, replaceNodeMedia, selectedNodeIdsRef],
    );

    const handleImageInputChange = useCallback(
        async (event: ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            const target = uploadTargetRef.current;
            try {
                if (!file || !uploadNodeType(file)) return;
                if (target?.nodeId) {
                    const targetNode = nodesRef.current.find((node) => node.id === target.nodeId);
                    const compatible = targetNode && (targetNode.type === uploadNodeType(file) || ![CanvasNodeType.Image, CanvasNodeType.Video, CanvasNodeType.Audio, CanvasNodeType.Text].includes(targetNode.type as CanvasNodeType));
                    if (!compatible) {
                        message.warning(translate("canvasPage.upload.sameTypeRequired"));
                        return;
                    }
                    await replaceNodeMedia(target.nodeId, file, { preserveSelection: target.preserveSelection });
                    return;
                }
                const position = target?.position || getCanvasCenter();
                await createFileNode(file, position);
            } finally {
                uploadTargetRef.current = null;
                event.target.value = "";
            }
        },
        [createFileNode, getCanvasCenter, message, nodesRef, replaceNodeMedia],
    );

    const handleDrop = useCallback(
        (event: DragEvent<HTMLDivElement>) => {
            if (isBatchTableDragEvent(event)) {
                event.preventDefault();
                event.stopPropagation();
                fileDragDepthRef.current = 0;
                setFileDropActive(false);
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            fileDragDepthRef.current = 0;
            setFileDropActive(false);
            const chapterPayload = parseProjectChapterPayload(event.dataTransfer.getData(CANVAS_PROJECT_CHAPTER_DND_TYPE));
            if (chapterPayload) {
                void handleProjectChapterInsert(chapterPayload, screenToCanvas(event.clientX, event.clientY));
                return;
            }
            const imageAssetId = event.dataTransfer.getData(CANVAS_IMAGE_ASSET_DND_TYPE);
            if (imageAssetId) {
                const asset = useAssetStore.getState().assets.find((item): item is ImageAsset => item.kind === "image" && item.id === imageAssetId);
                if (!asset) {
                    message.warning(translate("canvasPage.upload.assetMissing"));
                    return;
                }
                void createImageAssetNode(asset, screenToCanvas(event.clientX, event.clientY));
                return;
            }
            const files = Array.from(event.dataTransfer.files).filter((item) => uploadNodeType(item));
            if (!files.length) return;
            const position = screenToCanvas(event.clientX, event.clientY);
            if (files.length > 1) {
                void handleUploadFiles(files, position);
                return;
            }
            const file = files[0];
            const target = [...nodesRef.current].reverse().find((node) => {
                const compatible = node.type === uploadNodeType(file) && node.metadata?.fileUpload !== "queued";
                return compatible && position.x >= node.position.x && position.x <= node.position.x + node.width && position.y >= node.position.y && position.y <= node.position.y + node.height;
            });
            if (target) {
                void replaceNodeMedia(target.id, file).then((replaced) => {
                    if (replaced) message.success(translate("canvasPage.upload.mediaReplaced"));
                });
                return;
            }
            void createFileNode(file, position);
        },
        [createFileNode, createImageAssetNode, handleProjectChapterInsert, handleUploadFiles, message, nodesRef, replaceNodeMedia, screenToCanvas],
    );

    const handleFileDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (isBatchTableDragEvent(event)) {
            event.preventDefault();
            event.stopPropagation();
            fileDragDepthRef.current = 0;
            setFileDropActive(false);
            return;
        }
        if (!hasDraggedFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        fileDragDepthRef.current += 1;
        setFileDropActive(true);
    }, []);

    const handleFileDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (isBatchTableDragEvent(event)) {
            event.preventDefault();
            event.stopPropagation();
            fileDragDepthRef.current = 0;
            setFileDropActive(false);
            return;
        }
        if (!hasDraggedFiles(event) && !Array.from(event.dataTransfer.types).includes(CANVAS_PROJECT_CHAPTER_DND_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
    }, []);

    const handleFileDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
        if (isBatchTableDragEvent(event)) {
            event.preventDefault();
            event.stopPropagation();
            fileDragDepthRef.current = 0;
            setFileDropActive(false);
            return;
        }
        if (!hasDraggedFiles(event)) return;
        fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
        if (fileDragDepthRef.current === 0) setFileDropActive(false);
    }, []);

    const pasteAssistantImage = useCallback(
        (file: File) => {
            void createFileNode(file, getCanvasCenter()).then((inserted) => {
                if (inserted) message.success(translate("canvasPage.upload.imageFromClipboard"));
            });
        },
        [createFileNode, getCanvasCenter, message],
    );

    const openAssetsAtPosition = useCallback((position?: Position) => {
        assetInsertPositionRef.current = position || null;
        setAssetPickerOpen(true);
    }, []);

    const closeAssetPicker = useCallback(() => {
        assetInsertPositionRef.current = null;
        setAssetPickerOpen(false);
    }, []);

    const createAssetPayloadNode = useCallback(async (payload: InsertAssetPayload, center: Position) => {
        if (payload.kind === "character") {
            // 角色卡是竖版海报式主视觉，默认用 3:4 竖幅。
            const width = 264;
            const height = 352;
            return {
                id: `character-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                type: CanvasNodeType.Text,
                title: payload.title,
                position: { x: center.x - width / 2, y: center.y - height / 2 },
                width,
                height,
                metadata: {
                    workflowKind: "character",
                    characterAssetId: payload.assetId,
                    characterVersionId: payload.versionId,
                    characterVersionPolicy: payload.officialAssetId ? "pinned" : "current",
                    characterName: payload.title,
                    characterPrompt: payload.prompt,
                    characterAliases: payload.aliases,
                    characterDefinition: payload.definition,
                    characterCoverUrl: payload.coverUrl,
                    characterVisualStatus: payload.visualStatus,
                    characterVoiceStatus: payload.voiceStatus,
                    characterVoiceName: payload.voiceName,
                    characterVoiceSampleResourceId: payload.voiceSampleResourceId,
                    characterVoiceProfile: payload.voiceProfile,
                    characterVoiceInstructions: payload.voiceInstructions,
                    assetId: payload.assetId,
                    officialAssetId: payload.officialAssetId,
                    officialCharacterSnapshot: payload.officialCharacterSnapshot,
                    status: NODE_STATUS_SUCCESS,
                    fontSize: 14,
                },
            } satisfies CanvasNodeData;
        }
        if (payload.kind === "text") {
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: payload.content, status: NODE_STATUS_SUCCESS, assetId: payload.assetId, originalFileName: payload.originalFileName }),
                title: payload.title || payload.content.slice(0, 32) || "Assistant Text",
            };
            return node;
        }
        if (payload.kind === "audio") {
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
            const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            return {
                id,
                type: CanvasNodeType.Audio,
                title: payload.title,
                position: { x: center.x - spec.width / 2, y: center.y - spec.height / 2 },
                width: spec.width,
                height: spec.height,
                metadata: {
                    content: payload.url,
                    storageKey: payload.storageKey,
                    originalFileName: payload.originalFileName,
                    durationMs: payload.durationMs,
                    bytes: payload.bytes,
                    mimeType: payload.mimeType || "audio/mpeg",
                    assetId: payload.assetId,
                    officialAssetId: payload.officialAssetId,
                    status: NODE_STATUS_SUCCESS,
                },
            } satisfies CanvasNodeData;
        }
        if (payload.kind === "video") {
            const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
            const size = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_SIZE.width, VIDEO_NODE_MAX_SIZE.height);
            const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            return {
                id,
                type: CanvasNodeType.Video,
                title: payload.title,
                position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
                width: size.width,
                height: size.height,
                metadata: {
                    content: payload.url,
                    previewContent: payload.coverUrl,
                    storageKey: payload.storageKey,
                    originalFileName: payload.originalFileName,
                    status: NODE_STATUS_SUCCESS,
                    naturalWidth: payload.width,
                    naturalHeight: payload.height,
                    durationMs: payload.durationMs,
                    hasAudio: payload.hasAudio,
                    bytes: payload.bytes,
                    mimeType: payload.mimeType || "video/mp4",
                    assetId: payload.assetId,
                    officialAssetId: payload.officialAssetId,
                },
            } satisfies CanvasNodeData;
        }
        const storedImage = payload.url
            ? { url: payload.url, storageKey: undefined, width: payload.width || 1, height: payload.height || 1, bytes: payload.bytes || 0, mimeType: payload.mimeType || "image/png" }
            : payload.storageKey
              ? { url: payload.dataUrl, storageKey: payload.storageKey, width: payload.width || 1, height: payload.height || 1, bytes: payload.bytes || 0, mimeType: payload.mimeType || "image/png" }
              : await uploadImage(payload.dataUrl);
        const meta = !payload.storageKey && (!payload.width || !payload.height) ? await readImageMeta(storedImage.url) : storedImage;
        const size = fitImageNodeSize(meta.width, meta.height);
        const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const metadata = storedImage.storageKey
            ? imageMetadata({ ...storedImage, storageKey: storedImage.storageKey, width: meta.width, height: meta.height })
            : { content: storedImage.url, status: NODE_STATUS_SUCCESS, naturalWidth: meta.width, naturalHeight: meta.height, bytes: storedImage.bytes, mimeType: storedImage.mimeType };
        return {
            id,
            type: CanvasNodeType.Image,
            title: payload.title || "Generated Image",
            position: { x: center.x - size.width / 2, y: center.y - size.height / 2 },
            width: size.width,
            height: size.height,
            metadata: { ...metadata, prompt: payload.title, assetId: payload.assetId, officialAssetId: payload.officialAssetId, originalFileName: payload.originalFileName },
        } satisfies CanvasNodeData;
    }, []);

    const handleRecoveredAssetInsert = useCallback(
        async (payload: RecoveredMediaPayload, resourceId: string, signal: AbortSignal) => {
            const session = uploadSessionRef.current;
            const scope = getActiveUserScope();
            const origin = getCanvasCenter();
            const candidate = await createAssetPayloadNode(payload, origin);
            if (!session.active || scope !== getActiveUserScope() || signal.aborted) throw new DOMException("Aborted", "AbortError");
            const store = useCanvasStore.getState();
            const project = store.openProject(canvasId);
            if (!project) throw new Error(translate("canvasPage.taskRecovery.recoveryUnavailable"));
            if (canvasMediaResourceIds(nodesRef.current).has(resourceId) || canvasMediaResourceIds(project.nodes).has(resourceId)) throw new Error(translate("canvasC.workspaceHistory.alreadyLinked"));
            const placed = applyCanvasMediaGridLayout([...nodesRef.current, candidate], createCanvasMediaGridLayout(origin, [candidate.id]));
            const node = placed[placed.length - 1];
            // 只向最新快照追加找回的节点。云端确认不能依赖下一轮 React effect 或面板仍然打开。
            store.updateProject(canvasId, { nodes: [...project.nodes, node] });
            setNodes((current) => (current.some((item) => item.id === node.id) ? current : [...current, node]));
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            return node;
        },
        [canvasId, createAssetPayloadNode, getCanvasCenter, nodesRef, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds],
    );

    const insertAssetPayloads = useCallback(
        async (payloads: InsertAssetPayload[], origin: Position, successMessage: string, failureMessage: string): Promise<CanvasNodeData[]> => {
            const session = uploadSessionRef.current;
            const scope = getActiveUserScope();
            try {
                const created = await Promise.all(payloads.map((payload) => createAssetPayloadNode(payload, origin)));
                if (!session.active || scope !== getActiveUserScope()) return [];
                const layoutBatch = createCanvasMediaGridLayout(
                    origin,
                    created.map((node) => node.id),
                );
                setNodes((current) => applyCanvasMediaGridLayout([...current, ...created], layoutBatch));
                setSelectedNodeIds(new Set(created.map((node) => node.id)));
                setSelectedConnectionId(null);
                setDialogNodeId(null);
                message.success(successMessage);
                return created;
            } catch (error) {
                message.error(error instanceof Error ? error.message : failureMessage);
                throw error;
            }
        },
        [createAssetPayloadNode, message, setDialogNodeId, setNodes, setSelectedConnectionId, setSelectedNodeIds],
    );

    const handleAssetsInsert = useCallback(
        async (payloads: InsertAssetPayload[], position?: Position): Promise<CanvasNodeData[]> => {
            const origin = position || assetInsertPositionRef.current || getCanvasCenter();
            return insertAssetPayloads(payloads, origin, translate("canvasPage.upload.assetsInserted", { count: payloads.length }), translate("canvasPage.upload.assetsInsertFailed"));
        },
        [getCanvasCenter, insertAssetPayloads],
    );

    const handleProjectAssetsInsert = useCallback(
        async (payloads: InsertAssetPayload[], position?: Position): Promise<CanvasNodeData[]> => {
            const origin = position || getCanvasCenter();
            return insertAssetPayloads(payloads, origin, translate("canvasPage.upload.projectAssetsInserted", { count: payloads.length }), translate("canvasPage.upload.projectAssetsInsertFailed"));
        },
        [getCanvasCenter, insertAssetPayloads],
    );

    return {
        assetPickerOpen,
        closeAssetPicker,
        createFileNode,
        createAssetPayloadNode,
        createImageAssetNode,
        fileDropActive,
        handleAssetsInsert,
        handleDrop,
        handleFileDragEnter,
        handleFileDragLeave,
        handleFileDragOver,
        handleImageInputChange,
        handleProjectAssetsInsert,
        handleRecoveredAssetInsert,
        handleProjectChapterInsert,
        handleUploadFiles,
        handleUploadRequest,
        imageInputRef,
        closeUploadModal,
        openAssetsAtPosition,
        pasteAssistantImage,
        pasteSystemClipboard,
        replaceNodeMedia,
        startUploadStatus,
        uploadModalOpen,
        uploadQueue,
        enqueueUploadFiles,
        removeUploadQueueItem,
        retryUploadQueue,
        retryUploadRecovery,
        clearCompletedUploadQueue,
        uploadStatus,
    };
}

function hasDraggedFiles(event: DragEvent<HTMLElement>) {
    return Array.from(event.dataTransfer.types).includes("Files");
}

function parseProjectChapterPayload(value: string): CanvasProjectChapterPayload | null {
    if (!value) return null;
    try {
        const payload = JSON.parse(value) as Partial<CanvasProjectChapterPayload>;
        const validSource = payload.sourceText === undefined || typeof payload.sourceText === "string";
        return typeof payload.id === "string" && typeof payload.projectId === "string" && typeof payload.title === "string" && validSource && typeof payload.position === "number" ? (payload as CanvasProjectChapterPayload) : null;
    } catch {
        return null;
    }
}

function htmlToPlainText(value: string) {
    if (!value) return "";
    const document = new DOMParser().parseFromString(value, "text/html");
    return document.body.textContent?.trim() || "";
}
