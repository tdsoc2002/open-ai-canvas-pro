// 节点提示词面板的参考素材区：已连接参考的缩略图货架、自动 @ 引用工具与拖拽排序。

import { Image as AntImage, Popover, Switch } from "antd";
import { useReducedMotion } from "motion/react";
import { MediaPreview } from "@/components/media-preview";
import { AntTooltip } from "@/components/ui/base/tooltip/ant-tooltip";
import { AtSign, FileText, GripVertical, ImageIcon, Link2, Music2, Pencil, Play, UserRound, Video, X } from "@/components/ui/icons";
import { type CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { buildLibTVVideoSourceUrl } from "@/lib/canvas/libtv-import";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { usePopoverAnchorAlign } from "@/hooks/use-popover-anchor-align";
import { resolveVideoMediaUrl } from "@/services/file-storage";
import { CanvasNodeType } from "@/types/canvas";
import type { CanvasTheme } from "./canvas-node-prompt-panel";

const referenceHoverMediaClassName = "block max-h-[var(--canvas-mention-hover-preview-size)] max-w-[var(--canvas-mention-hover-preview-size)] rounded-[var(--r-md)] object-contain";

const REFERENCE_TOOLS_POPOVER_GAP = 8;
const REFERENCE_TOOLS_MIN_DOWNWARD_SPACE = 180;
const REFERENCE_TOOLS_COMPOSER_SELECTOR = ".canvas-node-composer, .creation-chat-composer, .wb-composer";

export function ReferenceToolsPopover({
    canAutoMention,
    autoLinkEnabled,
    onAutoMention,
    onAutoLinkEnabledChange,
    compact,
}: {
    canAutoMention: boolean;
    autoLinkEnabled: boolean;
    onAutoMention: () => void;
    onAutoLinkEnabledChange: (enabled: boolean) => void;
    compact: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [popupLayout, setPopupLayout] = useState({ preferBelow: true, offsetY: REFERENCE_TOOLS_POPOVER_GAP });
    const popoverRef = usePopoverAnchorAlign(open);

    const syncPopupLayout = useCallback(() => {
        const anchor = popoverRef.current?.nativeElement;
        if (!anchor) return;
        const { top, bottom } = anchor.getBoundingClientRect();
        const composerRect = anchor.closest<HTMLElement>(REFERENCE_TOOLS_COMPOSER_SELECTOR)?.getBoundingClientRect();
        const anchorBottom = composerRect && composerRect.bottom >= bottom && composerRect.bottom - bottom <= 40 ? composerRect.bottom : bottom;
        const anchorTop = composerRect && top >= composerRect.top && composerRect.top >= 180 ? composerRect.top : top;
        const spaceAbove = Math.max(0, anchorTop);
        const spaceBelow = Math.max(0, window.innerHeight - anchorBottom);
        const preferBelow = spaceBelow >= REFERENCE_TOOLS_MIN_DOWNWARD_SPACE || spaceBelow >= spaceAbove;
        const offsetY = preferBelow ? Math.round(anchorBottom - bottom + REFERENCE_TOOLS_POPOVER_GAP) : -Math.round(top - anchorTop + REFERENCE_TOOLS_POPOVER_GAP);
        setPopupLayout((prev) => (prev.preferBelow === preferBelow && prev.offsetY === offsetY ? prev : { preferBelow, offsetY }));
    }, [popoverRef]);

    useLayoutEffect(() => {
        if (!open) return;
        syncPopupLayout();
        window.addEventListener("resize", syncPopupLayout);
        window.addEventListener("scroll", syncPopupLayout, true);
        return () => {
            window.removeEventListener("resize", syncPopupLayout);
            window.removeEventListener("scroll", syncPopupLayout, true);
        };
    }, [open, syncPopupLayout]);

    useLayoutEffect(() => {
        if (!open) return;
        popoverRef.current?.forceAlign();
    }, [open, popoverRef, popupLayout]);

    return (
        <Popover
            ref={popoverRef}
            open={open}
            onOpenChange={(next) => {
                if (next) syncPopupLayout();
                setOpen(next);
            }}
            trigger="click"
            placement={popupLayout.preferBelow ? "bottomRight" : "topRight"}
            align={{ offset: [0, popupLayout.offsetY], overflow: { adjustX: true, adjustY: false, shiftX: true, shiftY: true } }}
            classNames={{ root: "canvas-reference-tools-popover", container: "canvas-reference-tools-surface" }}
            styles={{
                root: { width: "min(232px, calc(100vw - 24px))", filter: "none" },
                container: { padding: "var(--space-2)" },
                content: { padding: 0, color: "var(--popover-foreground)" },
            }}
            arrow={false}
            content={
                <>
                    <div className="px-2 pt-1 text-sm font-semibold leading-5">智能引用</div>
                    <div className="px-2 py-2">
                        <div className="flex min-h-7 items-center justify-between gap-3 text-sm">
                            <span className="flex items-center gap-2">
                                <Link2 aria-hidden className="size-3.5 text-muted-foreground" />
                                AutoLink
                            </span>
                            <Switch size="small" checked={autoLinkEnabled} onChange={onAutoLinkEnabledChange} aria-label="AutoLink" />
                        </div>
                        <div className="text-xs leading-5 text-muted-foreground">
                            输入素材名称或序号，按 <kbd className="rounded border border-border px-1 font-sans text-[11px]">Tab</kbd> 引用
                        </div>
                    </div>
                    <div className="border-t border-border pt-1">
                        <button
                            type="button"
                            className="canvas-reference-tools-mention-button flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-65"
                            disabled={!canAutoMention}
                            onClick={onAutoMention}
                        >
                            <AtSign aria-hidden className="size-3.5" />
                            一键引用全文
                        </button>
                    </div>
                </>
            }
        >
            <button
                type="button"
                className={`canvas-node-composer-settings-trigger canvas-node-composer-reference-tools-trigger inline-flex shrink-0 items-center gap-1 ${compact ? "is-compact" : ""}`}
                aria-label="智能引用"
                aria-expanded={open}
                title="智能引用"
            >
                <Link2 aria-hidden className="size-3.5" />
                {!compact ? <span>引用</span> : null}
            </button>
        </Popover>
    );
}

export function ConnectedReferenceShelf({
    targetNodeId,
    references,
    frameSlots,
    theme,
    onInsert,
    canInsert,
    onRemove,
    onReorder,
    onReplaceReference,
    onReplaceReferenceFiles,
}: {
    targetNodeId?: string;
    references: CanvasResourceReference[];
    frameSlots?: ReactNode;
    theme: CanvasTheme;
    onInsert: (reference: CanvasResourceReference) => void;
    canInsert?: (reference: CanvasResourceReference) => boolean;
    onRemove?: (reference: CanvasResourceReference) => void;
    onReorder?: (orderedNodeIds: string[]) => void;
    onReplaceReference?: (oldReference: CanvasResourceReference, sourceNodeId: string) => void;
    onReplaceReferenceFiles?: (oldReference: CanvasResourceReference, files: File[]) => void;
}) {
    const activeReferences = references.filter((item) => item.active && item.kind !== "skill" && item.kind !== "tool");
    const [imagePreview, setImagePreview] = useState<CanvasResourceReference | null>(null);
    const [draggedReferenceId, setDraggedReferenceId] = useState<string | null>(null);
    const [dropTargetReferenceId, setDropTargetReferenceId] = useState<string | null>(null);
    if (!activeReferences.length && !frameSlots) return null;

    const moveReference = (sourceId: string, targetId: string) => {
        if (!onReorder || sourceId === targetId) return;
        const sourceIndex = activeReferences.findIndex((reference) => reference.nodeId === sourceId);
        const targetIndex = activeReferences.findIndex((reference) => reference.nodeId === targetId);
        if (sourceIndex < 0 || targetIndex < 0) return;
        const ordered = [...activeReferences];
        const [moved] = ordered.splice(sourceIndex, 1);
        ordered.splice(targetIndex, 0, moved);
        onReorder(ordered.map((reference) => reference.nodeId));
    };

    const moveReferenceByOffset = (sourceId: string, offset: -1 | 1) => {
        const sourceIndex = activeReferences.findIndex((reference) => reference.nodeId === sourceId);
        const target = activeReferences[sourceIndex + offset];
        if (!target) return;
        moveReference(sourceId, target.nodeId);
    };

    return (
        <>
            <div className="canvas-node-composer-references" role="group" aria-label="已连接素材">
                <div className="canvas-node-composer-references-track thin-scrollbar">
                    {frameSlots}
                    {activeReferences.map((reference, index) => {
                        const insertable = !canInsert || canInsert(reference);
                        const isVideo = reference.kind === "video";
                        const previewUrl = isVideo || reference.kind === "image" || reference.kind === "character" ? reference.previewUrl : undefined;
                        const videoSourceUrl = reference.videoSourceUrl || reference.mediaUrl;
                        const canPlayVideo = isVideo && Boolean(reference.storageKey || videoSourceUrl);
                        const canPreviewImage = Boolean(previewUrl) && !isVideo;
                        const hasPreview = Boolean(previewUrl) || canPlayVideo;
                        const duration = isVideo && reference.durationMs && reference.durationMs > 0 ? (reference.durationMs / 1000).toFixed(1) : "";
                        const previewStyle = { background: theme.toolbar.itemHover, color: theme.node.text, outlineColor: theme.node.activeStroke };
                        const isDropTarget = dropTargetReferenceId === reference.id;
                        const previewLabel = canPreviewImage ? `预览 ${reference.title}` : insertable ? `插入 @${reference.label}` : reference.title || reference.label;
                        const thumbnail =
                            hasPreview && isVideo ? (
                                <span
                                    className="canvas-node-reference-preview"
                                    style={previewStyle}
                                    role="img"
                                    aria-label={duration ? `${reference.title || reference.label}，${duration} 秒` : reference.title || reference.label}
                                    tabIndex={0}
                                    onMouseDown={(event) => event.preventDefault()}
                                >
                                    <ReferenceThumbnail reference={reference} />
                                    {canPlayVideo ? (
                                        <span className="canvas-node-reference-play" aria-hidden="true">
                                            <Play className="size-3 fill-current" />
                                        </span>
                                    ) : null}
                                    {duration ? (
                                        <span className="canvas-node-reference-duration" aria-hidden="true">
                                            {duration}s
                                        </span>
                                    ) : null}
                                </span>
                            ) : (
                                <button
                                    type="button"
                                    className="canvas-node-reference-preview"
                                    style={previewStyle}
                                    title={previewUrl ? undefined : previewLabel}
                                    aria-label={previewLabel}
                                    disabled={!canPreviewImage && !insertable}
                                    onClick={() => (canPreviewImage ? setImagePreview(reference) : onInsert(reference))}
                                >
                                    <ReferenceThumbnail reference={reference} />
                                </button>
                            );
                        return (
                            <span
                                key={reference.id}
                                className="canvas-node-reference-chip relative"
                                data-reference-chip="true"
                                data-reference-kind={reference.kind}
                                data-reference-id={reference.id}
                                data-reference-node-id={reference.nodeId}
                                data-reference-label={reference.label}
                                data-reference-title={reference.title || reference.label}
                                data-target-node-id={targetNodeId}
                                data-dragging={draggedReferenceId === reference.nodeId || undefined}
                                data-drop-target={isDropTarget ? "true" : undefined}
                                onDragOver={(event) => {
                                    if (draggedReferenceId) {
                                        if (!onReorder) return;
                                        event.preventDefault();
                                        event.dataTransfer.dropEffect = "move";
                                        return;
                                    }
                                    const hasImageNode = event.dataTransfer.types.includes("application/x-canvas-image-node-id");
                                    const hasFiles = event.dataTransfer.types.includes("Files");
                                    if (hasImageNode || hasFiles) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        event.dataTransfer.dropEffect = "copy";
                                        if (dropTargetReferenceId !== reference.id) {
                                            setDropTargetReferenceId(reference.id);
                                        }
                                    }
                                }}
                                onDragLeave={(event) => {
                                    if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                                        if (dropTargetReferenceId === reference.id) {
                                            setDropTargetReferenceId(null);
                                        }
                                    }
                                }}
                                onDrop={(event) => {
                                    if (dropTargetReferenceId === reference.id) {
                                        setDropTargetReferenceId(null);
                                    }
                                    if (draggedReferenceId) {
                                        event.preventDefault();
                                        const sourceId = draggedReferenceId || event.dataTransfer.getData("text/plain");
                                        setDraggedReferenceId(null);
                                        moveReference(sourceId, reference.nodeId);
                                        return;
                                    }
                                    const sourceNodeId = event.dataTransfer.getData("application/x-canvas-image-node-id");
                                    if (sourceNodeId && sourceNodeId !== reference.nodeId && onReplaceReference) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onReplaceReference(reference, sourceNodeId);
                                        return;
                                    }
                                    const files = Array.from(event.dataTransfer.files).filter((f) => f.type.startsWith("image/"));
                                    if (files.length && onReplaceReferenceFiles) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onReplaceReferenceFiles(reference, files);
                                        return;
                                    }
                                }}
                            >
                                {onReorder ? (
                                    <button
                                        type="button"
                                        className="canvas-node-reference-drag-handle"
                                        draggable
                                        title={`拖动调整 ${reference.label} 的顺序`}
                                        aria-label={`调整 ${reference.label} 的顺序；使用左右方向键也可移动`}
                                        onDragStart={(event) => {
                                            setDraggedReferenceId(reference.nodeId);
                                            event.dataTransfer.effectAllowed = "move";
                                            event.dataTransfer.setData("text/plain", reference.nodeId);
                                        }}
                                        onDragEnd={() => setDraggedReferenceId(null)}
                                        onKeyDown={(event) => {
                                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                                            event.preventDefault();
                                            moveReferenceByOffset(reference.nodeId, event.key === "ArrowLeft" ? -1 : 1);
                                        }}
                                        onPointerDown={(event) => event.stopPropagation()}
                                    >
                                        <GripVertical className="size-3" />
                                    </button>
                                ) : null}
                                <span className="canvas-node-reference-order" aria-hidden>
                                    {index + 1}
                                </span>
                                {hasPreview ? (
                                    <AntTooltip
                                        placement="top"
                                        align={{ offset: [0, -8] }}
                                        trigger={["hover", "focus"]}
                                        arrow={false}
                                        destroyOnHidden
                                        motion={{ motionName: "" }}
                                        getPopupContainer={() => document.body}
                                        styles={{
                                            root: { zIndex: "var(--z-tooltip)", pointerEvents: "none" },
                                            container: { padding: "var(--space-1)", borderRadius: "var(--r-lg)", boxShadow: "var(--shadow-md)" },
                                        }}
                                        title={
                                            imagePreview || draggedReferenceId ? null : canPlayVideo ? (
                                                <ReferenceVideoHoverPreview storageKey={reference.storageKey} sourceUrl={videoSourceUrl} poster={previewUrl} />
                                            ) : (
                                                <MediaPreview src={previewUrl || ""} kind="image" className={referenceHoverMediaClassName} />
                                            )
                                        }
                                    >
                                        {thumbnail}
                                    </AntTooltip>
                                ) : (
                                    thumbnail
                                )}
                                {insertable ? (
                                    <button type="button" className="canvas-node-reference-label" aria-label={`插入 @${reference.label}`} title={`插入 @${reference.label}`} onClick={() => onInsert(reference)}>
                                        <span className="opacity-55">@</span>
                                        <span className="truncate">{reference.displayLabel || reference.title || reference.label}</span>
                                    </button>
                                ) : null}
                                {onRemove ? (
                                    <button
                                        type="button"
                                        className="canvas-node-reference-remove"
                                        style={{ background: theme.toolbar.panel, borderColor: theme.node.stroke, color: theme.node.text }}
                                        title="移除参考并删除连接"
                                        aria-label={`移除参考 ${reference.label}`}
                                        onClick={(event) => {
                                            event.stopPropagation();
                                            onRemove(reference);
                                        }}
                                        onPointerDown={(event) => event.stopPropagation()}
                                    >
                                        <X className="size-3" />
                                    </button>
                                ) : null}
                            </span>
                        );
                    })}
                </div>
            </div>
            {imagePreview?.previewUrl ? (
                <AntImage
                    src={imagePreview.previewUrl}
                    alt={imagePreview.title || imagePreview.label}
                    style={{ display: "none" }}
                    preview={{
                        open: true,
                        movable: true,
                        minScale: 0.5,
                        maxScale: 12,
                        scaleStep: 0.25,
                        onOpenChange: (open) => !open && setImagePreview(null),
                    }}
                />
            ) : null}
        </>
    );
}

function ReferenceVideoHoverPreview({ storageKey, sourceUrl, poster }: { storageKey?: string; sourceUrl?: string; poster?: string }) {
    const [src, setSrc] = useState<string | null>(null);
    const reducedMotion = useReducedMotion();

    useEffect(() => {
        let cancelled = false;
        setSrc(null);
        void resolveVideoMediaUrl(storageKey, sourceUrl ? buildLibTVVideoSourceUrl(sourceUrl) : "").then(
            (url) => {
                if (!cancelled) setSrc(url);
            },
            () => {
                if (!cancelled) setSrc("");
            },
        );
        return () => {
            cancelled = true;
        };
    }, [storageKey, sourceUrl]);

    if (src === null) {
        return poster ? <MediaPreview src={poster} kind="image" className={referenceHoverMediaClassName} /> : <span>正在加载视频预览…</span>;
    }
    return <MediaPreview src={src} kind="video" poster={poster} autoPlay={!reducedMotion} className={referenceHoverMediaClassName} fallbackLabel="视频预览不可用" />;
}

export function ReferenceThumbnail({ reference }: { reference: CanvasResourceReference }) {
    if (reference.kind === "image" && reference.previewUrl) return <img src={reference.previewUrl} alt="" className="size-full object-cover" />;
    if (reference.kind === "video" && reference.previewUrl) return <img src={reference.previewUrl} alt="" className="size-full bg-black object-cover" loading="lazy" decoding="async" />;
    if (reference.kind === "character" && reference.previewUrl) return <img src={reference.previewUrl} alt="" className="size-full bg-black/5 object-contain" />;

    const Icon = reference.sourceType === CanvasNodeType.Drawing ? Pencil : reference.kind === "character" ? UserRound : reference.kind === "audio" ? Music2 : reference.kind === "video" ? Video : reference.kind === "image" ? ImageIcon : FileText;
    return (
        <span className="grid size-full place-items-center bg-black/10 text-current dark:bg-white/10">
            <Icon className="size-3.5 opacity-75" />
        </span>
    );
}
