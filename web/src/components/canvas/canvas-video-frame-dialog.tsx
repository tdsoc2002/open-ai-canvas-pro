import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { App, InputNumber } from "antd";
import { nanoid } from "nanoid";
import { Image as ImageIcon, Pause, Play, RotateCcw, SkipBack, SkipForward, X } from "@/components/ui/icons";

import { AppModal } from "@/components/ui/product/app-modal";
import { formatVideoFrameTime, normalizeVideoFrameTimes } from "@/lib/canvas/canvas-video-frame";
import { resolveMediaUrl } from "@/services/file-storage";
import type { CanvasNodeData } from "@/types/canvas";

type SelectedVideoFrame = {
    id: string;
    timeMs: number;
};

export type CanvasVideoFrameParams = {
    timesMs: number[];
};

type CanvasVideoFrameDialogProps = {
    node: CanvasNodeData;
    open: boolean;
    onClose: () => void;
    onConfirm: (params: CanvasVideoFrameParams) => void;
};

const MAX_SELECTED_FRAMES = 30;

const STAGE_STYLE: CSSProperties = {
    backgroundColor: "color-mix(in srgb, var(--foreground) 4%, var(--background))",
    backgroundImage: "radial-gradient(color-mix(in srgb, var(--foreground) 10%, transparent) 1px, transparent 1.4px)",
    backgroundSize: "18px 18px",
    backgroundPosition: "9px 9px",
    boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 9%, transparent)",
};

const FRAME_SHADOW_STYLE: CSSProperties = {
    boxShadow: "0 0 0 1px color-mix(in srgb, var(--foreground) 14%, transparent), 0 16px 40px -16px rgb(0 0 0 / 0.55)",
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function formatCompactTime(ms: number) {
    const safeSeconds = Math.max(0, Number.isFinite(ms) ? ms / 1000 : 0);
    const totalTenths = Math.round(safeSeconds * 10);
    const mins = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function CanvasVideoFrameDialog({ node, open, onClose, onConfirm }: CanvasVideoFrameDialogProps) {
    const { message } = App.useApp();
    const videoRef = useRef<HTMLVideoElement>(null);
    const trackRef = useRef<HTMLDivElement>(null);
    const scrubPointerRef = useRef<number | null>(null);
    const [videoUrl, setVideoUrl] = useState("");
    const [videoError, setVideoError] = useState(false);
    const [aspectRatio, setAspectRatio] = useState(0);
    const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
    const [durationMs, setDurationMs] = useState(0);
    const [currentTimeMs, setCurrentTimeMs] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [frames, setFrames] = useState<SelectedVideoFrame[]>([]);

    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setVideoUrl("");
        setVideoError(false);
        setAspectRatio(0);
        setResolution(null);
        setDurationMs(0);
        setCurrentTimeMs(0);
        setPlaying(false);
        setFrames([]);
        const storageKey = node.metadata?.storageKey || "";
        const fallback = node.metadata?.content || "";
        void resolveMediaUrl(storageKey, fallback).then(
            (url) => {
                if (!cancelled) {
                    setVideoUrl(url);
                    setVideoError(!url);
                }
            },
            () => {
                if (!cancelled) setVideoError(true);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [node.id, node.metadata?.content, node.metadata?.storageKey, open]);

    useEffect(() => {
        if (!playing) return;
        let frameId = 0;
        const sync = () => {
            const video = videoRef.current;
            if (video) setCurrentTimeMs(Math.round(video.currentTime * 1000));
            frameId = requestAnimationFrame(sync);
        };
        frameId = requestAnimationFrame(sync);
        return () => cancelAnimationFrame(frameId);
    }, [playing]);

    const seekTo = (timeMs: number) => {
        const normalized = normalizeVideoFrameTimes([timeMs], durationMs)[0];
        if (normalized === undefined) return;
        setCurrentTimeMs(normalized);
        if (videoRef.current) videoRef.current.currentTime = normalized / 1000;
    };

    const seekFromPointer = (clientX: number) => {
        const bounds = trackRef.current?.getBoundingClientRect();
        if (!bounds || !bounds.width || durationMs <= 0) return;
        const ratio = clamp((clientX - bounds.left) / bounds.width, 0, 1);
        seekTo(Math.round(ratio * Math.max(0, durationMs - 1)));
    };

    const togglePlay = () => {
        const video = videoRef.current;
        if (!video || !durationMs) return;
        if (video.paused || video.ended) {
            if (video.ended) video.currentTime = 0;
            void video.play().catch(() => undefined);
        } else {
            video.pause();
        }
    };

    const addFrame = (timeMs: number) => {
        const normalized = normalizeVideoFrameTimes([timeMs], durationMs)[0];
        if (normalized === undefined) {
            message.warning("视频时长未就绪，请稍候再试");
            return;
        }
        if (frames.some((frame) => frame.timeMs === normalized)) {
            message.info("该时间点已经添加");
            return;
        }
        if (frames.length >= MAX_SELECTED_FRAMES) {
            message.warning(`单次最多提取 ${MAX_SELECTED_FRAMES} 帧，请先完成当前批次`);
            return;
        }
        setFrames((current) => [...current, { id: nanoid(), timeMs: normalized }].sort((left, right) => left.timeMs - right.timeMs));
    };

    const removeFrame = (id: string) => setFrames((current) => current.filter((frame) => frame.id !== id));
    const lastFrameMs = Math.max(0, durationMs - 1);
    const width = node.metadata?.naturalWidth || resolution?.width;
    const height = node.metadata?.naturalHeight || resolution?.height;
    const progress = durationMs > 0 ? clamp(currentTimeMs / durationMs, 0, 1) : 0;

    return (
        <AppModal
            title="提取视频画面"
            open={open}
            onCancel={onClose}
            width={720}
            centered
            destroyOnHidden
            okText={frames.length ? `提取 ${frames.length} 帧` : "提取画面"}
            okButtonProps={{ disabled: !frames.length }}
            onOk={() => {
                if (frames.length) onConfirm({ timesMs: frames.map((frame) => frame.timeMs) });
            }}
        >
            <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-[var(--fs-caption)]">
                    {node.title ? <InfoChip className="max-w-56 truncate">{node.title}</InfoChip> : null}
                    {width && height ? (
                        <InfoChip>
                            {width} × {height}
                        </InfoChip>
                    ) : null}
                    {durationMs ? <InfoChip>{(durationMs / 1000).toFixed(1)} 秒</InfoChip> : null}
                    <InfoChip>上限 {MAX_SELECTED_FRAMES} 帧</InfoChip>
                </div>

                <div className="relative flex min-h-56 items-center justify-center overflow-hidden rounded-[var(--r-lg)] px-6 py-5" style={STAGE_STYLE}>
                    {videoUrl && !videoError ? (
                        <div
                            className="relative overflow-hidden rounded-[var(--r-md)] bg-black"
                            style={{
                                ...FRAME_SHADOW_STYLE,
                                width: `min(100%, ${42 * (aspectRatio || 16 / 9)}vh)`,
                                aspectRatio: aspectRatio || 16 / 9,
                            }}
                        >
                            <video
                                ref={videoRef}
                                src={videoUrl}
                                playsInline
                                preload="auto"
                                aria-label="源视频预览"
                                className="block size-full cursor-pointer object-contain"
                                onClick={togglePlay}
                                onLoadedMetadata={(event) => {
                                    const video = event.currentTarget;
                                    if (video.videoWidth && video.videoHeight) {
                                        setAspectRatio(video.videoWidth / video.videoHeight);
                                        setResolution({ width: video.videoWidth, height: video.videoHeight });
                                    }
                                    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
                                    setDurationMs(Math.round(video.duration * 1000));
                                    setCurrentTimeMs(Math.round(video.currentTime * 1000));
                                }}
                                onTimeUpdate={(event) => {
                                    if (!playing) setCurrentTimeMs(Math.round(event.currentTarget.currentTime * 1000));
                                }}
                                onSeeked={(event) => setCurrentTimeMs(Math.round(event.currentTarget.currentTime * 1000))}
                                onPlay={() => setPlaying(true)}
                                onPause={() => setPlaying(false)}
                                onEnded={() => setPlaying(false)}
                                onError={() => setVideoError(true)}
                            />
                        </div>
                    ) : (
                        <p role={videoError ? "alert" : "status"} className="grid h-40 place-items-center text-[var(--fs-ui)] text-muted-foreground">
                            {videoError ? "视频预览加载失败，请检查素材是否仍然可用" : "正在加载视频…"}
                        </p>
                    )}
                </div>

                <div className="space-y-2 rounded-[var(--r-lg)] bg-surface-tertiary px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            disabled={!durationMs}
                            aria-label={playing ? "暂停预览" : "播放预览"}
                            onClick={togglePlay}
                            className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--r-md)] text-foreground/85 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                        >
                            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                        </button>

                        <div
                            ref={trackRef}
                            role="slider"
                            tabIndex={durationMs ? 0 : -1}
                            aria-label="取帧时间轴"
                            aria-valuemin={0}
                            aria-valuemax={lastFrameMs}
                            aria-valuenow={currentTimeMs}
                            aria-valuetext={formatVideoFrameTime(currentTimeMs)}
                            className="group relative flex h-7 min-w-24 flex-1 cursor-pointer touch-none items-center select-none rounded-[var(--r-xs)] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onPointerDown={(event) => {
                                if (event.button !== 0 || !event.isPrimary || !durationMs) return;
                                event.preventDefault();
                                scrubPointerRef.current = event.pointerId;
                                event.currentTarget.setPointerCapture(event.pointerId);
                                if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
                                seekFromPointer(event.clientX);
                            }}
                            onPointerMove={(event) => {
                                if (scrubPointerRef.current === event.pointerId) seekFromPointer(event.clientX);
                            }}
                            onPointerUp={(event) => {
                                if (scrubPointerRef.current !== event.pointerId) return;
                                scrubPointerRef.current = null;
                                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                                    event.currentTarget.releasePointerCapture(event.pointerId);
                                }
                            }}
                            onPointerCancel={() => {
                                scrubPointerRef.current = null;
                            }}
                            onLostPointerCapture={() => {
                                scrubPointerRef.current = null;
                            }}
                            onKeyDown={(event) => {
                                if (!durationMs) return;
                                if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                                    event.preventDefault();
                                    seekTo(currentTimeMs - (event.shiftKey ? 1000 : 100));
                                } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                                    event.preventDefault();
                                    seekTo(currentTimeMs + (event.shiftKey ? 1000 : 100));
                                } else if (event.key === "Home") {
                                    event.preventDefault();
                                    seekTo(0);
                                } else if (event.key === "End") {
                                    event.preventDefault();
                                    seekTo(lastFrameMs);
                                } else if (event.key === " ") {
                                    event.preventDefault();
                                    togglePlay();
                                }
                            }}
                        >
                            <div className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/15">
                                <div className="h-full rounded-full bg-foreground/85" style={{ width: `${progress * 100}%` }} />
                            </div>
                            {durationMs > 0
                                ? frames.map((frame) => (
                                      <span
                                          key={frame.id}
                                          aria-hidden
                                          className="pointer-events-none absolute top-1/2 h-2.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-1 ring-background"
                                          style={{ left: `${clamp(frame.timeMs / durationMs, 0, 1) * 100}%` }}
                                      />
                                  ))
                                : null}
                            <span
                                aria-hidden
                                className="pointer-events-none absolute size-3 -translate-x-1/2 rounded-full bg-foreground shadow-xs ring-2 ring-background transition-transform duration-150 group-hover:scale-110 motion-reduce:transition-none"
                                style={{ left: `${progress * 100}%` }}
                            />
                        </div>

                        <span className="shrink-0 font-mono text-[var(--fs-label)] text-muted-foreground tabular-nums">
                            {formatCompactTime(currentTimeMs)} <span className="opacity-45">/</span> {durationMs ? formatCompactTime(durationMs) : "--:--.-"}
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-foreground/8 pt-2">
                        <label className="inline-flex items-center gap-1.5 text-[var(--fs-caption)] text-muted-foreground">
                            当前秒数
                            <InputNumber
                                size="small"
                                controls={false}
                                min={0}
                                max={Math.max(0, Number((lastFrameMs / 1000).toFixed(3)))}
                                step={0.05}
                                precision={3}
                                disabled={!durationMs}
                                value={Number((currentTimeMs / 1000).toFixed(3))}
                                className="w-20 font-mono tabular-nums"
                                aria-label="当前取帧时间（秒）"
                                onChange={(value) => seekTo(Math.round((value || 0) * 1000))}
                            />
                        </label>

                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                disabled={!durationMs}
                                onClick={() => {
                                    seekTo(0);
                                    addFrame(0);
                                }}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--r-md)] px-2.5 text-[var(--fs-caption)] text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                            >
                                <SkipBack className="size-3.5" aria-hidden />
                                首帧
                            </button>
                            <button
                                type="button"
                                disabled={!durationMs}
                                onClick={() => {
                                    seekTo(lastFrameMs);
                                    addFrame(lastFrameMs);
                                }}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--r-md)] px-2.5 text-[var(--fs-caption)] text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                            >
                                <SkipForward className="size-3.5" aria-hidden />
                                尾帧
                            </button>
                            <button
                                type="button"
                                disabled={!durationMs}
                                onClick={() => addFrame(currentTimeMs)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--r-md)] bg-[var(--btn-solid-bg)] px-3 text-[var(--fs-caption)] font-medium text-[var(--btn-solid-fg)] transition-colors hover:bg-[var(--btn-solid-hover-bg)] active:bg-[var(--btn-solid-active-bg)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                            >
                                <ImageIcon className="size-3.5" aria-hidden />
                                添加当前画面
                            </button>
                        </div>
                    </div>
                </div>

                <section aria-labelledby="selected-video-frames-title" className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                        <span id="selected-video-frames-title" className="text-[var(--fs-caption)] font-medium text-muted-foreground">
                            已选画面
                        </span>
                        <div className="flex items-center gap-2 text-[var(--fs-label)] text-muted-foreground tabular-nums">
                            {frames.length > 0 ? (
                                <button
                                    type="button"
                                    onClick={() => setFrames([])}
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--r-xs)] px-1.5 py-0.5 text-[var(--fs-label)] text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                >
                                    <RotateCcw className="size-3" aria-hidden />
                                    清空
                                </button>
                            ) : null}
                            <span>
                                {frames.length} / {MAX_SELECTED_FRAMES}
                            </span>
                        </div>
                    </div>

                    {frames.length ? (
                        <div className="thin-scrollbar grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-4">
                            {frames.map((frame, index) => {
                                const active = Math.abs(currentTimeMs - frame.timeMs) < 40;
                                return (
                                    <div
                                        key={frame.id}
                                        className={`group flex min-w-0 items-center gap-1.5 rounded-[var(--r-md)] px-2.5 py-1.5 transition-colors ${active ? "bg-foreground/12 ring-1 ring-foreground/22" : "bg-surface-tertiary hover:bg-foreground/8"}`}
                                    >
                                        <button type="button" onClick={() => seekTo(frame.timeMs)} className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                                            <span className="shrink-0 rounded-[var(--r-xs)] bg-foreground/10 px-1.5 py-0.5 font-mono text-[var(--fs-label)] text-muted-foreground tabular-nums">#{index + 1}</span>
                                            <span className="truncate font-mono text-[var(--fs-caption)] font-medium tabular-nums">{formatVideoFrameTime(frame.timeMs)}</span>
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`删除画面 ${index + 1}`}
                                            onClick={() => removeFrame(frame.id)}
                                            className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-[var(--r-xs)] text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                                        >
                                            <X className="size-3.5" />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="flex h-9 items-center justify-center rounded-[var(--r-md)] border border-dashed border-foreground/10 text-[var(--fs-caption)] text-muted-foreground">尚未添加时间点</div>
                    )}
                </section>
            </div>
        </AppModal>
    );
}

function InfoChip({ children, className }: { children: ReactNode; className?: string }) {
    return <span className={`rounded-full bg-surface-tertiary px-2.5 py-1 text-foreground/70${className ? ` ${className}` : ""}`}>{children}</span>;
}
