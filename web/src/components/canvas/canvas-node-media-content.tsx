// 画布节点的媒体内容：图片、视频、音频的预览、懒加载与失活占位。
//
// 视频节点优先展示静态封面，缺图才按需抽帧，悬停或手动播放时启动播放器。

import { Image as ImageIcon, ImageOff, Music2, Notes, RotateCw, Video } from "@/components/ui/icons";
import "./canvas-image-state.css";
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import { CANVAS_ZOOM_IDLE_MS, useCanvasImageOriginal } from "./use-canvas-image-focus";
import { canvasNodeVideoPreviewReference } from "@/lib/canvas/canvas-media-preview";
import { canvasImageVariant } from "@/lib/canvas/canvas-node-lod";
import { canvasNodeRenderPadding } from "@/lib/canvas/canvas-render-budget";
import { createDefaultSubtitleStyle } from "@/types/timeline";
import { CanvasVideoPreviewImage } from "./canvas-video-preview-image";
import { VideoPlayer } from "@/components/video-player";
import { CanvasSubtitleOverlay } from "./canvas-subtitle-overlay";
import { type CanvasNodeData, type CanvasNodeMetadata, CanvasNodeType } from "@/types/canvas";
import { CanvasAudioPlayer } from "./canvas-audio-player";
import { buildLibTVImagePreviewUrl, buildLibTVVideoSourceUrl } from "@/lib/canvas/libtv-import";
import { resolveVideoMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { hydrateCanvasVideoPreview } from "@/services/canvas-video-preview";
import { type CanvasTheme } from "@/lib/canvas-theme";
import { fitImageMaterialNodeSize, fitImageNodeSize, fitVideoNodeToSource } from "@/lib/canvas/canvas-node-size";
import { getActiveUserScope } from "@/lib/user-scope";
import { useAssetStore } from "@/stores/use-asset-store";
import { isCanvasImageActive, prepareCanvasImage, subscribeCanvasImageActivity } from "@/services/canvas-image-loader";
import { acquireFinishedUploadPreview, hasFinishedUploadPreview } from "@/services/canvas-upload-preview";
import { useCachedResourceUrl } from "@/hooks/use-cached-resource-url";
import { acquireCachedResourceObjectUrl } from "@/services/resource-blob-cache";
import { forgetResourceVideoPoster, getDisplayImageAccess, getResourceAccess, getResourceHDVideoPoster, prepareResourceVideoPlayback, refreshResource, resourceFileUrl, resourceIdFromStorageKey, resolveResourceAccessURL } from "@/services/api/resources";
import type { CanvasNodeContentProps } from "./canvas-node-content";
import { ErrorContent, LoadingContent } from "./canvas-node-status-content";

export function ImageNodeContent(props: CanvasNodeContentProps) {
    const hasImage = Boolean(props.node.metadata?.content || props.node.metadata?.storageKey);
    if (!hasImage && props.isBatchRoot) {
        const content =
            props.node.metadata?.status === "loading" ? (
                <LoadingContent node={props.node} theme={props.theme} />
            ) : props.node.metadata?.status === "error" ? (
                <ErrorContent node={props.node} theme={props.theme} onRetry={props.onRetry} onReloadResource={props.onReloadResource} onOpenTaskDetails={props.onOpenTaskDetails} />
            ) : (
                <EmptyImageContent {...props} isBatchRoot={false} />
            );
        return (
            <BatchFrame
                batchPreviewNodes={props.batchPreviewNodes}
                batchCount={props.batchCount}
                batchExpanded={props.batchExpanded}
                batchOpening={props.batchOpening}
                batchRecovering={props.batchRecovering}
                theme={props.theme}
                onToggleBatch={props.onToggleBatch}
            >
                {content}
            </BatchFrame>
        );
    }
    if (!hasImage) return <EmptyImageContent {...props} />;
    return (
        <ImageContent
            renderLOD={props.renderLOD}
            disableMediaEffects={props.disableMediaEffects}
            batchPreviewNodes={props.batchPreviewNodes}
            node={props.node}
            theme={props.theme}
            isBatchRoot={props.isBatchRoot}
            batchCount={props.batchCount}
            batchExpanded={props.batchExpanded}
            batchOpening={props.batchOpening}
            batchRecovering={props.batchRecovering}
            onToggleBatch={props.onToggleBatch}
        />
    );
}

export function EmptyImageContent({ node, theme, isBatchRoot, batchCount, batchPreviewNodes, batchExpanded, batchOpening, batchRecovering, onToggleBatch }: CanvasNodeContentProps) {
    const isCharacterReference = node.metadata?.workflowKind === "character" && node.metadata?.characterView === "multi";
    const content = <EmptyMediaContent icon="image" label={isCharacterReference ? `${node.metadata?.characterName || node.title} · 多视角参考待生成` : "空图片节点"} theme={theme} />;
    if (isBatchRoot)
        return (
            <BatchFrame batchPreviewNodes={batchPreviewNodes} batchCount={batchCount} batchExpanded={batchExpanded} batchOpening={batchOpening} batchRecovering={batchRecovering} theme={theme} onToggleBatch={onToggleBatch}>
                {content}
            </BatchFrame>
        );
    return content;
}

export function EmptyVideoContent({ theme }: { theme: CanvasTheme }) {
    return <EmptyMediaContent icon="video" label="空视频节点" theme={theme} className="canvas-video-empty" />;
}

export function VideoNodeContent({ node, theme, mediaPlayback, renderLOD, disableMediaEffects }: CanvasNodeContentProps) {
    const source = node.metadata?.storageKey || node.metadata?.content;
    if (!source) return <EmptyVideoContent theme={theme} />;
    return (
        <div className="relative size-full overflow-hidden rounded-[var(--node-radius)] bg-black">
            <InactiveVideoPreview node={node} theme={theme} renderLOD={renderLOD} hasPlayer={Boolean(mediaPlayback)} disableMediaEffects={disableMediaEffects} />
            {mediaPlayback ? <CanvasVideoPlayback key={source} node={node} theme={theme} mediaPlayback={mediaPlayback} disableMediaEffects={disableMediaEffects} /> : null}
        </div>
    );
}

function CanvasVideoPlayback({ node, theme, mediaPlayback, disableMediaEffects }: Pick<CanvasNodeContentProps, "node" | "theme" | "disableMediaEffects"> & { mediaPlayback: NonNullable<CanvasNodeContentProps["mediaPlayback"]> }) {
    const playerBoxRef = useRef<HTMLDivElement>(null);
    const { updateMediaNode } = useCanvasNodeActions();
    const { url, loading, onError, retry } = useVideoPlaybackUrl(node, true);
    const subtitleEntries = node.metadata?.subtitleEntries || [];
    const subtitleStyle = node.metadata?.subtitleStyle || createDefaultSubtitleStyle();
    const [currentTimeMs, setCurrentTimeMs] = useState(0);
    const [videoSize, setVideoSize] = useState<{ width: number; height: number } | null>(null);
    const [videoReady, setVideoReady] = useState(false);
    // 播放器身份是节点上的媒体（storageKey），不是当前签名地址：续签只换 src，不重建播放器、不退回静态预览。
    const playerKey = node.metadata?.storageKey || node.id;

    useEffect(() => {
        setVideoReady(false);
    }, [playerKey]);

    useEffect(() => {
        if (!url) setVideoReady(false);
    }, [url]);

    useEffect(() => {
        const box = playerBoxRef.current;
        const video = box?.querySelector("video");
        if (!video) return;
        const handleLoadedMetadata = () => {
            const width = video.videoWidth;
            const height = video.videoHeight;
            const durationMs = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration * 1000) : 0;
            if (width > 0 && height > 0) {
                setVideoSize({ width, height });
            }
            if (width <= 0 && height <= 0 && durationMs <= 0) return;
            updateMediaNode?.(node.id, (current) => {
                const metadata = current.metadata;
                const nextMetadata = { ...metadata };
                let changed = false;
                if (width > 0 && height > 0 && (metadata?.naturalWidth !== width || metadata?.naturalHeight !== height)) {
                    nextMetadata.naturalWidth = width;
                    nextMetadata.naturalHeight = height;
                    changed = true;
                }
                if (durationMs > 0 && (!metadata?.durationMs || metadata.durationMs <= 0)) {
                    nextMetadata.durationMs = durationMs;
                    changed = true;
                }
                // 占位框可能是默认 16:9；拿到真实画面后按比例校正（手动尺寸、锁定节点不动）。
                const fitted = width > 0 && height > 0 ? fitVideoNodeToSource(current, width, height) : current;
                if (!changed && fitted === current) return current;
                return { ...fitted, metadata: changed ? nextMetadata : metadata };
            });
        };
        video.addEventListener("loadedmetadata", handleLoadedMetadata);
        handleLoadedMetadata();
        if (!subtitleEntries.length) return () => video.removeEventListener("loadedmetadata", handleLoadedMetadata);
        const handleTimeUpdate = () => setCurrentTimeMs(Math.round(video.currentTime * 1000));
        video.addEventListener("timeupdate", handleTimeUpdate);
        return () => {
            video.removeEventListener("timeupdate", handleTimeUpdate);
            video.removeEventListener("loadedmetadata", handleLoadedMetadata);
        };
    }, [node.id, node.metadata?.naturalHeight, node.metadata?.naturalWidth, subtitleEntries.length, updateMediaNode, url]);

    if (!url) {
        return (
            <div className="absolute inset-x-0 bottom-0 z-10 flex items-center justify-center bg-black/70 px-2 py-2 text-xs text-white" data-canvas-no-zoom>
                {loading ? (
                    <span role="status">正在准备播放</span>
                ) : (
                    <button
                        type="button"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            retry();
                        }}
                    >
                        视频暂时无法播放 · 重试
                    </button>
                )}
            </div>
        );
    }

    const sourceRatio = (videoSize?.width || node.metadata?.naturalWidth || node.width) / Math.max(1, videoSize?.height || node.metadata?.naturalHeight || node.height);
    const fitHeight = Math.min(node.height, node.width / Math.max(0.01, sourceRatio));
    const fitWidth = Math.round(fitHeight * sourceRatio);
    const activeEntry = subtitleEntries.find((entry) => currentTimeMs >= entry.startMs && currentTimeMs < entry.endMs);
    const activeHighlight = activeEntry ? (node.metadata?.subtitleHighlights || []).find((item) => item.entryIndex === activeEntry.index) : undefined;

    return (
        <div
            ref={playerBoxRef}
            className={`absolute inset-0 flex items-center justify-center bg-black ${disableMediaEffects ? "" : "transition-opacity duration-[var(--motion-dur-fast)] motion-reduce:transition-none"} ${videoReady ? "opacity-100" : "pointer-events-none opacity-0"}`}
        >
            <div className="relative" style={{ width: fitWidth, height: Math.round(fitHeight) }}>
                <VideoPlayer
                    key={playerKey}
                    src={url}
                    mimeType={node.metadata?.mimeType}
                    title={node.title || "视频"}
                    hasAudio={inferVideoHasAudio(node.metadata)}
                    playbackRequest={mediaPlayback}
                    preload="auto"
                    brandColor={theme.accent.primary}
                    className="h-full w-full rounded-[var(--node-radius)] bg-black"
                    dataCanvasNoZoom
                    compactControls
                    onCanPlay={() => setVideoReady(true)}
                    onError={onError}
                />
                {activeEntry && activeEntry.text.trim() ? <CanvasSubtitleOverlay text={activeEntry.text} highlight={activeHighlight} style={subtitleStyle} /> : null}
            </div>
        </div>
    );
}

export function inferVideoHasAudio(metadata: CanvasNodeData["metadata"]): boolean | undefined {
    if (typeof metadata?.hasAudio === "boolean") return metadata.hasAudio;
    // Generated nodes from older saves may not have `hasAudio` yet. In that
    // case an explicit generation setting is the only persisted signal we
    // have; leave all other videos in the unknown state.
    const value = metadata?.generateAudio?.trim().toLowerCase();
    if (["false", "0", "off", "no", "disabled"].includes(value || "")) return false;
    if (["true", "1", "on", "yes", "enabled"].includes(value || "")) return true;
    return undefined;
}

export function AudioNodeContent({ node, theme }: CanvasNodeContentProps) {
    if (!node.metadata?.content && !node.metadata?.storageKey) return <EmptyMediaContent icon="audio" label="空音频节点" theme={theme} iconWidth={32} />;
    return <CanvasAudioPlayer node={node} theme={theme} />;
}

function InactiveVideoPreview({ node, theme, renderLOD, hasPlayer, disableMediaEffects }: Pick<CanvasNodeContentProps, "node" | "theme" | "renderLOD" | "disableMediaEffects"> & { hasPlayer: boolean }) {
    const previewRef = useRef<HTMLDivElement>(null);
    const resourceId = resourceIdFromStorageKey(node.metadata?.storageKey);
    const inPreviewWindow = renderLOD === "preview" && Boolean(resourceId);
    const nearViewport = useNearViewport(previewRef, inPreviewWindow);
    const focused = useCanvasImageOriginal(node.id);
    const sourceKey = node.metadata?.storageKey || node.metadata?.content;
    const assetId = node.metadata?.assetId;
    const persistedPreview = canvasNodeVideoPreviewReference(node);
    const persistedPreviewSource = persistedPreview?.src;
    const persistedPreviewStorageKey = persistedPreview?.storageKey;
    const linkedCover = useAssetStore(({ assets }) => {
        if (persistedPreview || !assetId || !sourceKey) return undefined;
        const asset = assets.find((item) => item.id === assetId);
        if (asset?.kind !== "video" || (asset.data.storageKey || asset.data.url) !== sourceKey) return undefined;
        const id = resourceIdFromStorageKey(asset.data.storageKey);
        if (asset.coverUrl === asset.data.url || asset.coverUrl === node.metadata?.content || (id && asset.coverUrl === resourceFileUrl(id))) return undefined;
        return asset.coverUrl;
    });
    const previewKey = persistedPreview || linkedCover ? JSON.stringify([sourceKey, persistedPreviewStorageKey, persistedPreviewSource || linkedCover]) : "";
    const [failedPreviewKey, setFailedPreviewKey] = useState("");
    const markPreviewUnavailable = useCallback(() => {
        forgetResourceVideoPoster(node.metadata?.storageKey);
        setFailedPreviewKey(previewKey);
    }, [node.metadata?.storageKey, previewKey]);
    const showPersistedPreview = Boolean(previewKey && failedPreviewKey !== previewKey);
    const { updateMediaNode } = useCanvasNodeActions();
    const updateMediaNodeRef = useRef(updateMediaNode);
    const canHydrate = !showPersistedPreview && nearViewport && Boolean(sourceKey && updateMediaNode);
    const [hydrating, setHydrating] = useState(false);
    const [localPreview, setLocalPreview] = useState<{ sourceKey: string | undefined; url?: string; poster?: CanvasNodeMetadata["videoPreview"] }>();
    const localPreviewUrl = localPreview?.sourceKey === sourceKey ? localPreview?.url : undefined;
    const pendingPoster = !showPersistedPreview && localPreview?.sourceKey === sourceKey ? localPreview?.poster : undefined;
    const localPreviewUrlRef = useRef("");

    useEffect(() => {
        updateMediaNodeRef.current = updateMediaNode;
    }, [updateMediaNode]);

    useEffect(
        () => () => {
            if (localPreviewUrlRef.current) URL.revokeObjectURL(localPreviewUrlRef.current);
        },
        [],
    );

    useEffect(() => {
        if (localPreviewUrlRef.current) {
            URL.revokeObjectURL(localPreviewUrlRef.current);
            localPreviewUrlRef.current = "";
        }
        setLocalPreview(undefined);
        if (!canHydrate) {
            setHydrating(false);
            return;
        }
        const scope = getActiveUserScope();
        const controller = new AbortController();
        setHydrating(true);
        void hydrateCanvasVideoPreview(node, controller.signal)
            .then((hydrated) => {
                if (!hydrated || controller.signal.aborted) {
                    if (hydrated?.localUrl) URL.revokeObjectURL(hydrated.localUrl);
                    return;
                }
                if (hydrated.localUrl) {
                    if (localPreviewUrlRef.current) URL.revokeObjectURL(localPreviewUrlRef.current);
                    localPreviewUrlRef.current = hydrated.localUrl;
                    setLocalPreview({ sourceKey, url: hydrated.localUrl });
                }
                void hydrated.persisted.then((videoPreview) => {
                    if (controller.signal.aborted || !videoPreview || getActiveUserScope() !== scope) return;
                    // 平台小图已就绪，显示不必等待整组媒体元数据写回画布。
                    if (!hydrated.localUrl) setLocalPreview({ sourceKey, poster: videoPreview });
                    // 首帧就是画面本身：未播放过的节点也按首帧比例校正，不再横着显示竖屏视频。
                    updateMediaNodeRef.current?.(node.id, (current) => {
                        if (current.type !== CanvasNodeType.Video || (current.metadata?.storageKey || current.metadata?.content) !== sourceKey || getActiveUserScope() !== scope) return current;
                        const currentPreview = canvasNodeVideoPreviewReference(current);
                        if (currentPreview?.src !== persistedPreviewSource || currentPreview?.storageKey !== persistedPreviewStorageKey) return current;
                        const withPreview = { ...current, metadata: { ...current.metadata, videoPreview } };
                        const natural = current.metadata?.naturalWidth && current.metadata.naturalHeight ? { width: current.metadata.naturalWidth, height: current.metadata.naturalHeight } : { width: videoPreview.width, height: videoPreview.height };
                        return fitVideoNodeToSource(withPreview, natural.width, natural.height);
                    });
                });
            })
            .catch(() => undefined)
            .finally(() => {
                if (!controller.signal.aborted) setHydrating(false);
            });
        return () => {
            controller.abort();
        };
    }, [canHydrate, node.id, node.metadata?.importSource?.provider, sourceKey, persistedPreviewSource, persistedPreviewStorageKey]);

    if (nearViewport && (showPersistedPreview || pendingPoster || localPreviewUrl)) {
        return (
            <div ref={previewRef} className="relative size-full overflow-hidden rounded-[var(--node-radius)] bg-black">
                {showPersistedPreview || pendingPoster ? (
                    <CanvasVideoPreviewImage
                        node={pendingPoster ? { ...node, metadata: { ...node.metadata, videoPreview: pendingPoster } } : node}
                        eager={inPreviewWindow || Boolean(pendingPoster)}
                        fallbackSrc={linkedCover}
                        alt={`${node.title || "视频"} 静态预览`}
                        loading="lazy"
                        decoding="sync"
                        draggable={false}
                        className="pointer-events-none size-full select-none object-contain"
                        fallback={<Video className="size-7 text-white/40" />}
                        onUnavailable={markPreviewUnavailable}
                    />
                ) : (
                    <img src={localPreviewUrl} alt={`${node.title || "视频"} 静态预览`} loading="lazy" decoding="sync" draggable={false} className="pointer-events-none size-full select-none object-contain" />
                )}
                {resourceId && updateMediaNode ? <HDVideoPoster key={resourceId} resourceId={resourceId} focused={focused} hasPlayer={hasPlayer} disableMediaEffects={disableMediaEffects} /> : null}
            </div>
        );
    }
    return (
        <div ref={previewRef} className="relative size-full">
            <InactiveMediaCard icon={<Video className="size-7" />} title={node.title || "视频"} hint={hydrating ? "正在生成首帧" : !nearViewport ? "进入视口后加载首帧" : ""} theme={theme} />
        </div>
    );
}

function HDVideoPoster({ resourceId, focused, hasPlayer, disableMediaEffects }: { resourceId: string; focused: boolean; hasPlayer: boolean; disableMediaEffects?: boolean }) {
    const [url, setUrl] = useState("");
    const [ready, setReady] = useState(false);
    useEffect(() => {
        if (!focused) {
            if (!url) return;
            const release = setTimeout(
                () => {
                    setReady(false);
                    setUrl("");
                },
                disableMediaEffects ? 0 : 160,
            );
            return () => clearTimeout(release);
        }
        // 播放已开始加载时不重复抽帧，已有高清封面继续垫在播放器下方。
        if (url || hasPlayer) return;
        const controller = new AbortController();
        void getResourceHDVideoPoster(resourceId, controller.signal)
            .then((blob) => {
                if (!controller.signal.aborted) setUrl(URL.createObjectURL(blob));
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted) console.warn("视频高清封面加载失败", error instanceof Error ? error.name : "UnknownError");
            });
        return () => controller.abort();
    }, [resourceId, focused, url, hasPlayer, disableMediaEffects]);

    useEffect(() => {
        if (url) return () => URL.revokeObjectURL(url);
    }, [url]);

    if (!url) return null;
    return (
        <img
            src={url}
            alt=""
            decoding="async"
            draggable={false}
            onLoad={(event) => {
                const image = event.currentTarget;
                void image.decode().then(
                    () => {
                        if (image.isConnected) setReady(true);
                    },
                    () => {
                        if (image.isConnected) console.warn("视频高清封面解码失败");
                    },
                );
            }}
            onError={() => console.warn("视频高清封面解码失败")}
            className={`pointer-events-none absolute inset-0 size-full select-none object-contain ${disableMediaEffects ? "" : "transition-opacity duration-[var(--motion-dur-fast)] motion-reduce:transition-none"} ${focused && ready ? "opacity-100" : "opacity-0"}`}
        />
    );
}

const videoPlaybackRecoveryMaxAttempts = 8;
const videoPlaybackRecoveryDelayMs = 1_500;

function waitForVideoPlaybackRecovery(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
        let timer = 0;
        const finish = () => {
            window.clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
        };
        timer = window.setTimeout(finish, videoPlaybackRecoveryDelayMs);
        signal.addEventListener("abort", finish, { once: true });
    });
}

export function useVideoPlaybackUrl(node: CanvasNodeData, active: boolean) {
    const rawContent = node.metadata?.content || "";
    const fallback = node.metadata?.importSource?.provider === "libtv" ? buildLibTVVideoSourceUrl(rawContent) : rawContent;
    const storageKey = node.metadata?.storageKey || "";
    const subtitleResult = node.metadata?.videoEditOperation === "erase_subtitles" || Boolean(node.metadata?.videoSubtitleErase);
    const [url, setUrl] = useState("");
    const [loading, setLoading] = useState(active);
    const [attempt, setAttempt] = useState(0);
    const recoveryRef = useRef<AbortController | null>(null);
    const recoveryAttemptedRef = useRef(false);
    const sourceGenerationRef = useRef(0);

    useEffect(() => {
        sourceGenerationRef.current += 1;
        recoveryAttemptedRef.current = false;
        recoveryRef.current?.abort();
        recoveryRef.current = null;
        const controller = new AbortController();
        if (!active) {
            setUrl("");
            setLoading(false);
            return;
        }
        setLoading(true);
        const resourceId = resourceIdFromStorageKey(storageKey);
        const source = async () => {
            if (!subtitleResult || !resourceId) return resolveVideoMediaUrl(storageKey, fallback);
            const access = await getResourceAccess(storageKey, "display", "playback");
            if (controller.signal.aborted || access.actualVariant === "playback") return resolveResourceAccessURL(access.url);
            try {
                return resolveResourceAccessURL((await prepareResourceVideoPlayback(resourceId, controller.signal)).url);
            } catch (error) {
                if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) throw error;
                return resolveResourceAccessURL(access.url);
            }
        };
        void source()
            .then((resolved) => {
                if (!controller.signal.aborted) setUrl(resolved);
            })
            .catch((error) => {
                if (!controller.signal.aborted && error?.name !== "AbortError") setUrl(subtitleResult && resourceId ? resourceFileUrl(resourceId) : fallback);
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => {
            controller.abort();
            recoveryRef.current?.abort();
        };
    }, [active, attempt, fallback, storageKey, subtitleResult]);

    const onError = () => {
        const resourceId = resourceIdFromStorageKey(storageKey);
        if (!active) return;
        if (!resourceId || recoveryAttemptedRef.current) {
            setUrl("");
            setLoading(false);
            return;
        }
        recoveryAttemptedRef.current = true;
        if (subtitleResult && url !== resourceFileUrl(resourceId)) {
            // 副本已经就绪但浏览器无法解码时，只再尝试一次同一资源的原件。
            setUrl(resourceFileUrl(resourceId));
            setLoading(false);
            return;
        }
        const controller = new AbortController();
        const generation = sourceGenerationRef.current;
        recoveryRef.current?.abort();
        recoveryRef.current = controller;
        setUrl("");
        setLoading(true);

        const recover = async () => {
            for (let attempt = 0; attempt < videoPlaybackRecoveryMaxAttempts; attempt += 1) {
                if (controller.signal.aborted || generation !== sourceGenerationRef.current) return;
                if (attempt > 0) await waitForVideoPlaybackRecovery(controller.signal);
                if (controller.signal.aborted || generation !== sourceGenerationRef.current) return;

                let resource: Awaited<ReturnType<typeof refreshResource>>;
                try {
                    resource = await refreshResource(resourceId);
                } catch {
                    break;
                }
                const status = String(resource.playbackStatus || "").toLowerCase();
                if (resource.status !== "ready" || status === "none" || status === "failed") break;
                if (status !== "ready") {
                    if (resource.provider !== "local") break;
                    continue;
                }

                try {
                    const access = await getResourceAccess(storageKey, "display", "playback", "", { forceRefresh: true });
                    if (access.actualVariant !== "playback") continue;
                    const resolved = resolveResourceAccessURL(access.url);
                    if (!resolved) continue;
                    if (!controller.signal.aborted && generation === sourceGenerationRef.current) {
                        setUrl(resolved);
                        setLoading(false);
                    }
                    return;
                } catch {
                    // A ready status can race the access endpoint; the next bounded refresh retries it.
                }
            }
            if (!controller.signal.aborted && generation === sourceGenerationRef.current) {
                setUrl("");
                setLoading(false);
            }
        };

        void recover().finally(() => {
            if (recoveryRef.current === controller) recoveryRef.current = null;
        });
    };

    return { url, loading, onError, retry: () => setAttempt((value) => value + 1) };
}

export function InactiveMediaCard({ icon, title, hint, theme }: { icon: ReactNode; title: string; hint: string; theme: CanvasTheme }) {
    return (
        <div className="flex size-full flex-col items-center justify-center gap-2 rounded-[var(--node-radius)] px-4 text-center" style={{ background: theme.node.fill, color: theme.node.muted }}>
            <span className="opacity-40">{icon}</span>
            <span className="max-w-full truncate text-xs font-medium" title={title}>
                {title}
            </span>
            {hint ? <span className="text-[var(--fs-tiny)] opacity-50">{hint}</span> : null}
        </div>
    );
}

const emptyMediaIcons = {
    text: Notes,
    image: ImageIcon,
    video: Video,
    audio: Music2,
} as const;

export function EmptyMediaIcon({ icon, label, theme, iconWidth = 52, className = "flex size-full items-center justify-center" }: { icon: keyof typeof emptyMediaIcons; label: string; theme: CanvasTheme; iconWidth?: number; className?: string }) {
    const Icon = emptyMediaIcons[icon];
    const responsiveWidth =
        icon === "audio"
            ? `clamp(${iconWidth}px, calc(22px / var(--canvas-committed-scale, 1)), 54px)`
            : icon === "text"
              ? `clamp(${iconWidth}px, calc(26px / var(--canvas-committed-scale, 1)), 70px)`
              : `clamp(${iconWidth}px, calc(34px / var(--canvas-committed-scale, 1)), 92px)`;
    return (
        <div className={className} style={{ color: `color-mix(in srgb, ${theme.node.muted} 74%, ${theme.node.fill})` }}>
            <Icon size={iconWidth} strokeWidth={1.5} style={{ width: responsiveWidth, height: "auto" }} className="pointer-events-none max-h-1/2 max-w-1/2 shrink-0" data-icon={icon} aria-hidden="true" />
            <span className="sr-only">{label}</span>
        </div>
    );
}

const EmptyMediaContent = EmptyMediaIcon;

type ImageSourceSize = { width?: number; height?: number; thumbnail?: boolean };

export function ImageContent({
    renderLOD = "full",
    disableMediaEffects,
    node,
    theme,
    isBatchRoot,
    batchCount,
    batchPreviewNodes,
    batchExpanded,
    batchOpening,
    batchRecovering,
    onToggleBatch,
}: Pick<CanvasNodeContentProps, "renderLOD" | "disableMediaEffects" | "node" | "theme" | "isBatchRoot" | "batchCount" | "batchPreviewNodes" | "batchExpanded" | "batchOpening" | "batchRecovering" | "onToggleBatch">) {
    const imageContainerRef = useRef<HTMLDivElement>(null);
    // 预览节点已通过渲染窗口筛选，可直接显示缩略图。平移时按预览窗口边距回收，原图仍用较小的边距。
    const focused = useCanvasImageOriginal(node.id);
    const resourceVariant = canvasImageVariant(renderLOD, focused, Boolean(node.metadata?.imageLayer || node.metadata?.imageLayerGroup));
    const inPreviewWindow = resourceVariant === "thumbnail" && renderLOD === "preview" && Boolean(resourceIdFromStorageKey(node.metadata?.storageKey));
    const nearViewport = useNearViewport(imageContainerRef, inPreviewWindow);
    const showImage = nearViewport || hasFinishedUploadPreview(node.id, node.metadata?.storageKey);
    const { url, loading, failed: accessFailed, originalWidth, originalHeight, thumbnail, reloadLocalImage } = useNodeResourceUrl(node, showImage, resourceVariant);
    const importedFromLibTV = node.metadata?.importSource?.provider === "libtv";
    const { updateMediaNode } = useCanvasNodeActions();
    const measuredSizeRef = useRef<{ width: number; height: number } | null>(null);

    /**
     * 让节点跟随图片真实比例。
     *
     * 上传接口的 width/height 是可选的（services/api/resources.ts），拿不到时节点会落到
     * 默认的横向比例，竖图就被放进一个宽盒子、两侧留黑。这里在图片解码后量真实尺寸并校正。
     *
     * 判据是「用户有没有手动定过尺寸」，**不是**「有没有量过尺寸」——后者会让所有已经
     * 存过 naturalWidth 的旧节点永远得不到修正（第一版就是这么写的，所以没生效）。
     * 手动拉过（manualSize）或自由比例（freeResize）的节点只补记尺寸、不动宽高。
     */
    const fitToImage = (element: HTMLImageElement, sourceSize?: ImageSourceSize) => {
        // LibTV 已提供原图尺寸和节点尺寸；960px 缩略图不能反向覆盖这些数据。
        if (importedFromLibTV) return;
        const saved = node.metadata;
        // 上传节点的初始布局按本地原图尺寸计算。缩略图的舍入尺寸不能再次改变布局。
        const uploadSize = saved?.originalFileName && saved.naturalWidth && saved.naturalHeight ? { width: saved.naturalWidth, height: saved.naturalHeight } : undefined;
        const naturalWidth = uploadSize?.width || sourceSize?.width || (sourceSize?.thumbnail ? saved?.naturalWidth : element.naturalWidth);
        const naturalHeight = uploadSize?.height || sourceSize?.height || (sourceSize?.thumbnail ? saved?.naturalHeight : element.naturalHeight);
        if (!naturalWidth || !naturalHeight) return;
        if (measuredSizeRef.current?.width === naturalWidth && measuredSizeRef.current.height === naturalHeight) return;
        measuredSizeRef.current = { width: naturalWidth, height: naturalHeight };
        updateMediaNode?.(node.id, (current) => {
            const metadata = current.metadata;
            const needsMetadata = metadata?.naturalWidth !== naturalWidth || metadata?.naturalHeight !== naturalHeight;
            if (current.metadata?.freeResize || current.metadata?.manualSize || current.metadata?.locked) {
                return needsMetadata ? { ...current, metadata: { ...metadata, naturalWidth, naturalHeight } } : current;
            }
            // 独立素材使用有界预览框；解码回调不能重新把细长文字放大成超宽节点。
            const materialPreview = metadata?.imageLayerMaterial || (metadata?.isBatchRoot && batchPreviewNodes?.some((child) => child.metadata?.imageLayerMaterial));
            const size = materialPreview ? fitImageMaterialNodeSize(naturalWidth, naturalHeight) : fitImageNodeSize(naturalWidth, naturalHeight);
            const needsResize = Math.abs(size.width - current.width) >= 1 || Math.abs(size.height - current.height) >= 1;
            if (!needsMetadata && !needsResize) return current;
            return {
                ...current,
                ...(needsResize ? size : {}),
                metadata: needsMetadata ? { ...metadata, naturalWidth, naturalHeight } : metadata,
            };
        });
    };

    return (
        <BatchFrame
            batchPreviewNodes={renderLOD === "full" ? batchPreviewNodes : undefined}
            batchCount={isBatchRoot && renderLOD === "full" ? batchCount : 0}
            batchExpanded={batchExpanded}
            batchOpening={batchOpening}
            batchRecovering={batchRecovering}
            theme={theme}
            onToggleBatch={onToggleBatch}
        >
            <div ref={imageContainerRef} className="relative h-full w-full overflow-hidden rounded-[var(--node-radius)]">
                {showImage && (
                    <RetainedCanvasImage
                        identity={`${getActiveUserScope()}:${node.id}:${node.metadata?.storageKey || node.metadata?.content || "empty"}`}
                        nodeId={node.id}
                        priority={focused}
                        disableMediaEffects={disableMediaEffects}
                        src={url}
                        storageKey={node.metadata?.storageKey}
                        fallbackSrc={node.metadata?.content || ""}
                        originalSize={{ width: originalWidth, height: originalHeight, thumbnail }}
                        alt={node.title}
                        fitToImage={fitToImage}
                        className={`pointer-events-none block h-full w-full select-none ${node.metadata?.freeResize ? "object-fill" : "object-contain"}`}
                        loading={loading}
                        accessFailed={accessFailed}
                        onReload={reloadLocalImage}
                        theme={theme}
                    />
                )}
                {node.metadata?.imageLayerGroup?.incomplete ? (
                    <div role="status" className="absolute bottom-2 left-2 right-2 rounded bg-black/75 px-2 py-1 text-xs text-amber-300">
                        部分合成：{node.metadata.imageLayerGroup.incomplete.completed}/{node.metadata.imageLayerGroup.incomplete.total} 层已通过{node.metadata.imageLayerGroup.incomplete.missingBackground ? "，缺少完整背景" : ""}，展开可查看并重试失败层
                    </div>
                ) : null}
                {node.metadata?.imageLayerGroup?.compositeStatus === "updating" || node.metadata?.imageLayerGroup?.compositeStatus === "error" ? (
                    <div role="status" className="absolute inset-0 grid place-items-center bg-black/60 p-4 text-center text-xs text-white">
                        {node.metadata.imageLayerGroup.compositeStatus === "updating" ? "正在更新合成图…" : node.metadata.imageLayerGroup.compositeError || "合成图更新失败，请在图层管理中重试"}
                    </div>
                ) : null}
            </div>
        </BatchFrame>
    );
}

const IMAGE_SLOW_HINT_MS = 8000;

/** 新图解码完成才切换。同一张图切换清晰度时，复用旧 img 短暂覆盖在新图上。 */
export function RetainedCanvasImage({
    nodeId,
    identity,
    priority = false,
    disableMediaEffects = false,
    src,
    storageKey,
    fallbackSrc,
    originalSize,
    alt,
    fitToImage,
    className,
    loading,
    accessFailed = false,
    onReload,
    theme,
}: {
    nodeId?: string;
    identity: string;
    priority?: boolean;
    disableMediaEffects?: boolean;
    src: string;
    storageKey?: string;
    fallbackSrc: string;
    originalSize: ImageSourceSize;
    alt?: string;
    fitToImage: (image: HTMLImageElement, size?: ImageSourceSize) => void;
    className: string;
    loading: boolean;
    /** 访问地址换取失败且没有回退地址。 */
    accessFailed?: boolean;
    onReload?: () => void;
    theme: CanvasTheme;
}) {
    const [displayed, setDisplayed] = useState<{ identity: string; src: string; previousSrc?: string; replaced?: boolean } | null>(null);
    const [incoming, setIncoming] = useState<{ identity: string; requestSrc: string; url: string; size: ImageSourceSize } | null>(null);
    const fadePrevious = useCallback(
        (image: HTMLImageElement | null) => {
            if (!image) return;
            const release = () => setDisplayed((current) => (current?.previousSrc ? { ...current, previousSrc: undefined } : current));
            if (disableMediaEffects || !image.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches || image.closest(".no-motion, [data-generation-reveal='true']")) {
                release();
                return;
            }
            const fade = image.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" });
            void fade.finished.catch((error: unknown) => {
                if (typeof error !== "object" || error === null || !("name" in error) || error.name !== "AbortError") throw error;
            });
            fade.onfinish = release;
            return () => {
                fade.onfinish = null;
                fade.cancel();
            };
        },
        [disableMediaEffects],
    );
    const [preparing, setPreparing] = useState(false);
    const [slowIdentity, setSlowIdentity] = useState("");
    const [failedIdentity, setFailedIdentity] = useState("");
    const [retry, setRetry] = useState(0);
    const lastRetry = useRef(0);
    // 当前这次加载实际请求的地址；只有它占用了下载并发位时骨架才播放微光。
    const [attemptSrc, setAttemptSrc] = useState("");
    const activeSnapshot = useCallback(() => isCanvasImageActive(attemptSrc), [attemptSrc]);
    const downloading = useSyncExternalStore(subscribeCanvasImageActivity, activeSnapshot, () => false);
    const displayedRef = useRef(displayed);
    displayedRef.current = displayed;
    const originalWidth = originalSize.width;
    const originalHeight = originalSize.height;
    const currentRef = useRef({ identity, src, storageKey, fallbackSrc, originalSize, fitToImage });
    currentRef.current = { identity, src, storageKey, fallbackSrc, originalSize, fitToImage };
    const currentDisplayedSrc = displayed?.identity === identity ? displayed.src : "";
    const replacement = incoming?.identity === identity && incoming.requestSrc === src ? incoming : null;
    const previousSrc = currentDisplayedSrc ? displayed?.previousSrc : undefined;
    const uploadPreviewRef = useRef<ReturnType<typeof acquireFinishedUploadPreview>>(undefined);
    useLayoutEffect(() => {
        if (!nodeId) return;
        const preview = acquireFinishedUploadPreview(nodeId, storageKey);
        if (!preview) return;
        uploadPreviewRef.current = preview;
        setDisplayed((current) => (current?.identity === identity ? current : { identity, src: preview.url, replaced: true }));
        return () => {
            uploadPreviewRef.current = undefined;
            preview.release();
        };
    }, [identity, nodeId, storageKey]);

    useEffect(() => {
        const preview = uploadPreviewRef.current;
        if (!preview || !currentDisplayedSrc || currentDisplayedSrc === preview.url || previousSrc === preview.url) return;
        uploadPreviewRef.current = undefined;
        preview.release();
    }, [currentDisplayedSrc, previousSrc]);

    const showingBlob = currentDisplayedSrc.startsWith("blob:") || previousSrc?.startsWith("blob:");
    // 从原图降级时，上游已改为请求缩略图，仍在显示或淡出的 Blob 需要继续持有。
    useLayoutEffect(() => {
        if (!showingBlob || !storageKey?.startsWith("resource:")) return;
        const lease = acquireCachedResourceObjectUrl(storageKey);
        return () => lease?.release();
    }, [showingBlob, storageKey, identity]);

    // 预加载队列解码的是独立 Image。等实际挂载的 img 也可绘制后再交换，两层沿用各自的 DOM。
    const decodeReplacement = useCallback(
        (element: HTMLImageElement | null) => {
            if (!element || !replacement) return;
            let active = true;
            void element.decode().then(
                () => {
                    if (!active) return;
                    currentRef.current.fitToImage(element, replacement.size);
                    setDisplayed({ identity, src: replacement.url, previousSrc: currentDisplayedSrc, replaced: true });
                    setIncoming(null);
                },
                () => {
                    if (!active) return;
                    setIncoming(null);
                    setFailedIdentity(identity);
                },
            );
            return () => {
                active = false;
            };
        },
        [replacement, identity, currentDisplayedSrc],
    );

    useEffect(() => {
        const controller = new AbortController();
        const target = currentRef.current;
        setIncoming(null);
        // 只有点击重试的那次请求需要重签，后续缩回缩略图仍按当前地址加载。
        const manualRetry = retry !== lastRetry.current;
        lastRetry.current = retry;
        const resourceKey = target.storageKey?.startsWith("resource:") ? target.storageKey : "";
        const alreadyShown = displayedRef.current?.identity === identity && displayedRef.current.src === target.src;
        // 手动重试时即使没有地址也要重新换取访问地址；其他情况下没有地址就等待上游给出。
        if (alreadyShown || (!target.src && !(manualRetry && resourceKey))) {
            setPreparing(false);
            setSlowIdentity("");
            setFailedIdentity("");
            return () => controller.abort();
        }
        setPreparing(true);
        setFailedIdentity((current) => (current === identity ? "" : current));
        // 大图在慢网络下可能要几十秒，超过阈值后在骨架上提示仍在加载，避免像是卡死。
        const slowTimer = window.setTimeout(() => setSlowIdentity(identity), IMAGE_SLOW_HINT_MS);
        const isCurrent = () => !controller.signal.aborted && currentRef.current.identity === identity && currentRef.current.src === target.src;
        const isAbort = (error: unknown) => controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
        const show = (image: HTMLImageElement, url: string, size: ImageSourceSize) => {
            const current = displayedRef.current;
            if (current?.identity === identity && current.src !== url) {
                if (current.previousSrc) setDisplayed({ ...current, previousSrc: undefined });
                setIncoming({ identity, requestSrc: target.src, url, size });
                return;
            }
            currentRef.current.fitToImage(image, size);
            setDisplayed({ identity, src: url });
        };
        const attempt = (url: string) => {
            if (!controller.signal.aborted) setAttemptSrc(url);
            return prepareCanvasImage(url, controller.signal, undefined, priority);
        };
        const prepare = async () => {
            try {
                if (target.src && !manualRetry) {
                    try {
                        const candidate = await attempt(target.src);
                        if (isCurrent()) show(candidate, target.src, target.originalSize);
                        return;
                    } catch (error) {
                        if (isAbort(error)) return;
                        if (!resourceKey) throw error;
                    }
                }
                if (!resourceKey) {
                    const candidate = await attempt(target.src);
                    if (isCurrent()) show(candidate, target.src, target.originalSize);
                    return;
                }
                // 失败最常见的原因是缓存的签名地址过期或被 CDN 拒绝：强制重新签发原图地址再试一次，
                // 即使新地址与旧地址相同也重试（失败的解码不会被缓存）。
                const access = await getResourceAccess(resourceKey, "display", "original", "", { forceRefresh: true });
                const originalURL = resolveResourceAccessURL(access.url);
                if (!originalURL) throw new Error("资源访问地址为空");
                const original = await attempt(originalURL);
                if (isCurrent()) show(original, originalURL, { width: access.originalWidth, height: access.originalHeight });
            } catch (error) {
                if (isAbort(error) || !isCurrent()) return;
                setFailedIdentity(identity);
            } finally {
                window.clearTimeout(slowTimer);
                if (isCurrent()) {
                    setPreparing(false);
                    setSlowIdentity((current) => (current === identity ? "" : current));
                }
            }
        };
        void prepare();
        return () => {
            window.clearTimeout(slowTimer);
            controller.abort();
        };
    }, [identity, originalHeight, originalWidth, priority, retry, src, storageKey]);

    const failed = !preparing && (failedIdentity === identity || (accessFailed && !loading));
    const surfaceStyle = { "--canvas-gen-ink": theme.node.text, "--canvas-gen-surface": theme.node.fill, "--canvas-image-muted": theme.node.muted } as CSSProperties;
    const reload = () => {
        setFailedIdentity("");
        setRetry((count) => count + 1);
        onReload?.();
    };

    const retryButton = (label: string) => (
        <button
            type="button"
            data-canvas-no-zoom
            className="canvas-image-state-retry"
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                reload();
            }}
        >
            <RotateCw aria-hidden="true" />
            {label}
        </button>
    );

    return (
        <>
            <img
                key={currentDisplayedSrc}
                src={currentDisplayedSrc || undefined}
                alt={alt || ""}
                // 世界层每次缩放提交都会按新倍率重新栅格化；async 解码会让 Chromium 先画出
                // 空白再补图（缩放时白闪）。图片已由 prepareCanvasImage 预解码，同步解码只阻塞栅格不阻塞主线程。
                decoding="sync"
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                className={`absolute inset-0 ${className}`}
                // 新作品的出现动画只播放一次，换清晰度时不能再从模糊或透明开始。
                data-canvas-image-ready={currentDisplayedSrc ? "true" : "false"}
                style={{ visibility: currentDisplayedSrc ? "visible" : "hidden", animation: displayed?.replaced ? "none" : undefined }}
            />
            {replacement ? (
                <img
                    key={replacement.url}
                    ref={decodeReplacement}
                    src={replacement.url}
                    alt=""
                    aria-hidden="true"
                    data-canvas-image-ready="false"
                    draggable={false}
                    decoding="sync"
                    style={{ visibility: "hidden" }}
                    className={`pointer-events-none absolute inset-0 ${className}`}
                />
            ) : previousSrc ? (
                <img key={previousSrc} ref={fadePrevious} src={previousSrc} alt="" aria-hidden="true" data-canvas-image-ready="false" draggable={false} decoding="sync" className={`pointer-events-none absolute inset-0 ${className}`} />
            ) : null}
            {currentDisplayedSrc ? (
                <>
                    <span className="canvas-image-reveal-sweep" aria-hidden="true" style={{ "--canvas-gen-surface": theme.node.fill } as CSSProperties} />
                    {priority && failed ? (
                        <div className="canvas-image-state-hint" role="alert" style={surfaceStyle}>
                            {retryButton("原图加载失败 · 重试")}
                        </div>
                    ) : priority && preparing && slowIdentity === identity ? (
                        <span className="canvas-image-state-hint" role="status" style={surfaceStyle}>
                            原图加载中
                        </span>
                    ) : null}
                </>
            ) : loading || preparing ? (
                <span className="canvas-image-skeleton" data-active={downloading ? "true" : undefined} role="status" aria-label="正在载入图片" style={surfaceStyle}>
                    {slowIdentity === identity ? <span className="canvas-image-state-hint">图片较大，仍在加载</span> : null}
                </span>
            ) : failed ? (
                <div className="canvas-image-state" data-state="error" role="alert" style={surfaceStyle}>
                    <ImageOff className="canvas-image-state-icon" aria-hidden="true" />
                    <span className="canvas-image-state-label">图片暂时无法显示</span>
                    {retryButton("重新加载")}
                </div>
            ) : (
                // 尚未进入视口或还没有地址：用静态底板占住节点，不再露出画布网格。
                <div className="canvas-image-state" data-state="idle" aria-hidden="true" style={surfaceStyle}>
                    <ImageIcon className="canvas-image-state-icon" />
                </div>
            )}
        </>
    );
}

export function useNodeResourceUrl(node: CanvasNodeData, eager: boolean, variant: "original" | "thumbnail" = "original") {
    const storageKey = node.metadata?.storageKey || "";
    const rawContent = node.metadata?.content || "";
    const content = node.type === CanvasNodeType.Video && node.metadata?.importSource?.provider === "libtv" ? buildLibTVVideoSourceUrl(rawContent) : rawContent;
    // `previewContent` is intentionally passive-only.  When a media node is
    // activated, VideoPlayer/Audio must receive the playable asset, never the
    // LibTV OSS snapshot URL stored for the thumbnail.
    const fallback =
        node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio || (variant === "original" && content)
            ? content
            : node.metadata?.previewContent || (node.type === CanvasNodeType.Image && node.metadata?.importSource?.provider === "libtv" ? buildLibTVImagePreviewUrl(content) : content);
    const isRemoteResource = storageKey.startsWith("resource:");
    // Inline data URLs are already local, but decoding thousands of them is
    // still expensive. Images must wait for the same viewport gate as remote
    // resources; otherwise DOM virtualization does not reduce image work.
    const isLazyVisual = node.type === CanvasNodeType.Image;
    const isLocalImage = isLazyVisual && /^(image|generation-image):/.test(storageKey);
    const needsAccess = isRemoteResource || isLocalImage;
    const isHttpUrl = Boolean(fallback && !fallback.startsWith("data:"));
    // 本地 Blob 按原件缓存，不能作为缩略图命中。
    const sessionBlobUrl = useCachedResourceUrl(isRemoteResource && isLazyVisual && eager && variant === "original" ? storageKey : undefined);
    const initialUrl = sessionBlobUrl || (eager && !needsAccess && isLazyVisual && isHttpUrl ? fallback : needsAccess || isLazyVisual ? "" : fallback);
    const scope = getActiveUserScope();
    const identity = `${scope}:${node.id}:${storageKey || fallback}:${variant}`;
    const [localReload, setLocalReload] = useState(0);
    const initialResource = { identity, url: initialUrl, loading: !initialUrl && needsAccess && eager };
    const [resolved, setResolved] = useState<{ identity: string; url: string; loading: boolean; failed?: boolean; originalWidth?: number; originalHeight?: number; thumbnail?: boolean }>(initialResource);
    const current: typeof resolved = resolved.identity === identity ? resolved : initialResource;

    useEffect(() => {
        if (!needsAccess) {
            setResolved({ identity, url: isLazyVisual && !eager ? "" : fallback, loading: false });
            return;
        }
        if (!eager) {
            setResolved({ identity, url: "", loading: false });
            return;
        }
        const localUrl = sessionBlobUrl;
        if (localUrl) {
            setResolved({ identity, url: localUrl, loading: false });
            return;
        }
        const controller = new AbortController();
        setResolved({ identity, url: "", loading: true });
        // IndexedDB 原件跨刷新保存，节点快照里的 blob 地址只在旧页面会话有效。
        const fallbackUrl = isLocalImage && fallback.startsWith("blob:") ? "" : fallback;
        const resolve = isLocalImage
            ? resolveImageUrl(storageKey, fallbackUrl).then((url) => ({ url }))
            : getDisplayImageAccess(storageKey, variant, controller.signal).then((access) => ({
                  url: resolveResourceAccessURL(access.url),
                  originalWidth: access.originalWidth,
                  originalHeight: access.originalHeight,
                  thumbnail: access.actualVariant === "thumbnail",
              }));
        void resolve
            .then((result) => {
                if (!controller.signal.aborted) setResolved({ identity, ...result, loading: false, failed: !result.url });
            })
            .catch(() => {
                if (!controller.signal.aborted && getActiveUserScope() === scope) setResolved({ identity, url: fallbackUrl, loading: false, failed: !fallbackUrl });
            });
        return () => controller.abort();
    }, [eager, fallback, identity, isLazyVisual, isLocalImage, localReload, needsAccess, scope, storageKey, variant, sessionBlobUrl]);

    const isThumbnail = variant === "thumbnail";
    return {
        url: current.url,
        loading: current.loading,
        failed: Boolean(current.failed),
        originalWidth: isThumbnail ? current.originalWidth : undefined,
        originalHeight: isThumbnail ? current.originalHeight : undefined,
        thumbnail: current.thumbnail,
        reloadLocalImage: isLocalImage ? () => setLocalReload((count) => count + 1) : undefined,
    };
}

type MediaObserver = { observer: IntersectionObserver; listeners: Map<Element, (visible: boolean) => void> };
const imageObservers = new WeakMap<Element | Document, MediaObserver>();
const thumbnailObservers = new WeakMap<Element | Document, MediaObserver>();

function observeMediaVisibility(element: Element, inPreviewWindow: boolean, notify: (visible: boolean) => void) {
    const root = element.closest("[data-canvas-viewport]");
    const key = root ?? element.ownerDocument;
    const observers = inPreviewWindow ? thumbnailObservers : imageObservers;
    let group = observers.get(key);
    if (!group) {
        const listeners = new Map<Element, (visible: boolean) => void>();
        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
            },
            { root, rootMargin: `${canvasNodeRenderPadding(inPreviewWindow)}px` },
        );
        group = { observer, listeners };
        observers.set(key, group);
    }
    const { observer, listeners } = group;
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
        clearTimeout(exitTimer);
        if (!listeners.delete(element)) return;
        observer.unobserve(element);
        if (!listeners.size) {
            observer.disconnect();
            observers.delete(key);
        }
    };
    listeners.set(element, (visible) => {
        clearTimeout(exitTimer);
        // 缩放时节点短暂跨出缓冲区，等一轮输入停顿，回到视口便复用原图层。
        if (!visible && root?.getAttribute("data-canvas-viewport-interacting") === "true") {
            exitTimer = setTimeout(() => notify(false), CANVAS_ZOOM_IDLE_MS);
        } else notify(visible);
    });
    observer.observe(element);
    return stop;
}

function useNearViewport(ref: RefObject<Element | null>, inPreviewWindow = false) {
    const [nearViewport, setNearViewport] = useState(inPreviewWindow);
    useEffect(() => {
        const element = ref.current;
        if (!element || typeof IntersectionObserver === "undefined") {
            setNearViewport(true);
            return;
        }
        return observeMediaVisibility(element, inPreviewWindow, setNearViewport);
    }, [inPreviewWindow, ref]);
    return nearViewport;
}

export function BatchPreviewImage({ node }: { node: CanvasNodeData }) {
    const ref = useRef<HTMLDivElement>(null);
    const nearViewport = useNearViewport(ref);
    const { url } = useNodeResourceUrl(node, nearViewport, "thumbnail");
    return (
        <div ref={ref} className="h-full w-full overflow-hidden rounded-[inherit]">
            {url ? <img src={url} alt={`子图预览：${node.title}`} className="h-full w-full object-contain" draggable={false} /> : null}
        </div>
    );
}

export function BatchFrame({
    batchCount,
    batchPreviewNodes,
    batchExpanded,
    batchOpening,
    batchRecovering,
    theme,
    onToggleBatch,
    children,
}: {
    batchCount: number;
    batchPreviewNodes?: CanvasNodeData[];
    batchExpanded: boolean;
    batchOpening: boolean;
    batchRecovering: boolean;
    theme: CanvasTheme;
    onToggleBatch?: () => void;
    children: ReactNode;
}) {
    const isBatchRoot = batchCount > 1;
    return (
        <div
            className="group/batch relative h-full w-full overflow-visible"
            onDoubleClick={
                isBatchRoot
                    ? (event) => {
                          event.stopPropagation();
                          onToggleBatch?.();
                      }
                    : undefined
            }
        >
            {isBatchRoot ? (
                <div className="pointer-events-none absolute inset-0 overflow-visible">
                    {Array.from({ length: Math.min(batchCount - 1, 5) }).map((_, index) => {
                        const canClickStack = !batchExpanded && Boolean(onToggleBatch);
                        return (
                            <div
                                key={index}
                                className={`absolute rounded-[var(--r-lg)] transition-[transform,opacity] duration-200 ${canClickStack ? "pointer-events-auto cursor-pointer" : "pointer-events-none"}`}
                                title={canClickStack ? "点击展开图片组" : undefined}
                                onPointerDown={canClickStack ? (event) => event.stopPropagation() : undefined}
                                onMouseDown={canClickStack ? (event) => event.stopPropagation() : undefined}
                                onClick={
                                    canClickStack
                                        ? (event) => {
                                              event.stopPropagation();
                                              onToggleBatch?.();
                                          }
                                        : undefined
                                }
                                style={{
                                    inset: 0,
                                    background: theme.node.panel,
                                    boxShadow: `inset 0 0 0 1px ${theme.node.stroke}`,
                                    opacity: batchExpanded && !batchOpening ? 0.34 : 1,
                                    transform:
                                        batchOpening || batchRecovering ? `translate(${54 + index * 22}px, ${20 + index * 12}px) rotate(${8 + index * 5}deg) scale(.98)` : `translate(${34 + index * 18}px, ${14 + index * 10}px) rotate(${6 + index * 4}deg)`,
                                    zIndex: -index - 1,
                                }}
                            >
                                {batchPreviewNodes?.[index] ? <BatchPreviewImage node={batchPreviewNodes[index]} /> : null}
                            </div>
                        );
                    })}
                </div>
            ) : null}
            {children}
        </div>
    );
}
