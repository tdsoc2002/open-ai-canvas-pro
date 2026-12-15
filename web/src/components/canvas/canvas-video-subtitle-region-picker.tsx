import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { Pause, Play, RotateCcw, SquareDashed } from "@/components/ui/icons";

import { resolveMediaUrl } from "@/services/file-storage";
import type { CanvasNodeData, VideoSubtitleEraseRegion } from "@/types/canvas";

type Point = { x: number; y: number };
type Grip = readonly [-1 | 0 | 1, -1 | 0 | 1];
type Gesture =
    { kind: "create"; pointerId: number; start: Point } | { kind: "move"; pointerId: number; origin: Point; initial: VideoSubtitleEraseRegion } | { kind: "resize"; pointerId: number; origin: Point; initial: VideoSubtitleEraseRegion; grip: Grip };

const MIN_CREATE_SPAN = 0.015;
const MIN_REGION_SPAN = 0.025;

const GRIPS: readonly { name: string; cursor: CSSProperties["cursor"]; vector: Grip }[] = [
    { name: "nw", cursor: "nwse-resize", vector: [-1, -1] },
    { name: "n", cursor: "ns-resize", vector: [0, -1] },
    { name: "ne", cursor: "nesw-resize", vector: [1, -1] },
    { name: "w", cursor: "ew-resize", vector: [-1, 0] },
    { name: "e", cursor: "ew-resize", vector: [1, 0] },
    { name: "sw", cursor: "nesw-resize", vector: [-1, 1] },
    { name: "s", cursor: "ns-resize", vector: [0, 1] },
    { name: "se", cursor: "nwse-resize", vector: [1, 1] },
];

const STAGE_STYLE: CSSProperties = {
    backgroundColor: "color-mix(in srgb, var(--foreground) 4%, var(--background))",
    backgroundImage: "radial-gradient(color-mix(in srgb, var(--foreground) 10%, transparent) 1px, transparent 1.4px)",
    backgroundSize: "18px 18px",
    backgroundPosition: "9px 9px",
    boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 9%, transparent)",
};

const HINT_STYLE: CSSProperties = {
    background: "color-mix(in srgb, var(--popover) 86%, transparent)",
    boxShadow: "0 0 0 1px color-mix(in srgb, var(--foreground) 10%, transparent), var(--shadow-sm)",
};

const FRAME_SHADOW_STYLE: CSSProperties = {
    boxShadow: "0 0 0 1px color-mix(in srgb, var(--foreground) 14%, transparent), 0 16px 40px -16px rgb(0 0 0 / 0.55)",
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function regionBetween(start: Point, end: Point): VideoSubtitleEraseRegion {
    return {
        left: Math.min(start.x, end.x),
        top: Math.min(start.y, end.y),
        right: Math.max(start.x, end.x),
        bottom: Math.max(start.y, end.y),
    };
}

function moveRegion(box: VideoSubtitleEraseRegion, dx: number, dy: number): VideoSubtitleEraseRegion {
    const width = box.right - box.left;
    const height = box.bottom - box.top;
    const left = clamp(box.left + dx, 0, 1 - width);
    const top = clamp(box.top + dy, 0, 1 - height);
    return { left, top, right: left + width, bottom: top + height };
}

function resizeRegion(box: VideoSubtitleEraseRegion, grip: Grip, dx: number, dy: number): VideoSubtitleEraseRegion {
    const [gx, gy] = grip;
    const minW = Math.min(MIN_REGION_SPAN, box.right - box.left);
    const minH = Math.min(MIN_REGION_SPAN, box.bottom - box.top);
    const left = gx < 0 ? clamp(box.left + dx, 0, box.right - minW) : box.left;
    const right = gx > 0 ? clamp(box.right + dx, box.left + minW, 1) : box.right;
    const top = gy < 0 ? clamp(box.top + dy, 0, box.bottom - minH) : box.top;
    const bottom = gy > 0 ? clamp(box.bottom + dy, box.top + minH, 1) : box.bottom;
    return { left, top, right, bottom };
}

function formatCompactTime(seconds: number) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const totalTenths = Math.round(safe * 10);
    const mins = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function regionRectStyle(box: VideoSubtitleEraseRegion): CSSProperties {
    return {
        left: `${box.left * 100}%`,
        top: `${box.top * 100}%`,
        width: `${(box.right - box.left) * 100}%`,
        height: `${(box.bottom - box.top) * 100}%`,
    };
}

export function CanvasVideoSubtitleRegionPicker({
    node,
    region,
    onRegionChange,
    onDurationChange,
    onResolutionChange,
}: {
    node: CanvasNodeData;
    region?: VideoSubtitleEraseRegion;
    onRegionChange: (region: VideoSubtitleEraseRegion | undefined) => void;
    onDurationChange: (durationMs: number) => void;
    onResolutionChange?: (size: { width: number; height: number }) => void;
}) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const frameRef = useRef<HTMLDivElement>(null);
    const trackRef = useRef<HTMLDivElement>(null);
    const gestureRef = useRef<Gesture | null>(null);
    const scrubPointerRef = useRef<number | null>(null);
    const [src, setSrc] = useState("");
    const [failed, setFailed] = useState(false);
    const [aspectRatio, setAspectRatio] = useState(0);
    const [duration, setDuration] = useState(0);
    const [time, setTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [draft, setDraft] = useState<VideoSubtitleEraseRegion>();
    const storageKey = node.metadata?.storageKey;
    const content = node.metadata?.content;

    useEffect(() => {
        let active = true;
        void resolveMediaUrl(storageKey, content || "").then(
            (url) => {
                if (active) {
                    setSrc(url);
                    setFailed(!url);
                }
            },
            () => {
                if (active) setFailed(true);
            },
        );
        return () => {
            active = false;
        };
    }, [content, storageKey]);

    useEffect(() => {
        if (!playing) return;
        let frameId = 0;
        const sync = () => {
            const video = videoRef.current;
            if (video) setTime(video.currentTime);
            frameId = requestAnimationFrame(sync);
        };
        frameId = requestAnimationFrame(sync);
        return () => cancelAnimationFrame(frameId);
    }, [playing]);

    const pointInFrame = (clientX: number, clientY: number): Point | null => {
        const bounds = frameRef.current?.getBoundingClientRect();
        if (!bounds || !bounds.width || !bounds.height) return null;
        return {
            x: clamp((clientX - bounds.left) / bounds.width, 0, 1),
            y: clamp((clientY - bounds.top) / bounds.height, 0, 1),
        };
    };

    const computeNextRegion = (gesture: Gesture, point: Point): VideoSubtitleEraseRegion => {
        if (gesture.kind === "create") return regionBetween(gesture.start, point);
        const dx = point.x - gesture.origin.x;
        const dy = point.y - gesture.origin.y;
        return gesture.kind === "move" ? moveRegion(gesture.initial, dx, dy) : resizeRegion(gesture.initial, gesture.grip, dx, dy);
    };

    const startGesture = (event: PointerEvent<HTMLElement>, createGesture: (point: Point) => Gesture) => {
        if (event.button !== 0 || !event.isPrimary || gestureRef.current) return;
        const point = pointInFrame(event.clientX, event.clientY);
        if (!point) return;
        event.preventDefault();
        event.stopPropagation();
        const gesture = createGesture(point);
        gestureRef.current = gesture;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft(gesture.kind === "create" ? regionBetween(point, point) : gesture.initial);
    };

    const moveGesture = (event: PointerEvent<HTMLElement>) => {
        const gesture = gestureRef.current;
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        const point = pointInFrame(event.clientX, event.clientY);
        if (!point) return;
        setDraft(computeNextRegion(gesture, point));
    };

    const finishGesture = (event: PointerEvent<HTMLElement>) => {
        const gesture = gestureRef.current;
        if (!gesture || gesture.pointerId !== event.pointerId) return;
        const point = pointInFrame(event.clientX, event.clientY);
        gestureRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
        if (point) {
            const next = computeNextRegion(gesture, point);
            const minSpan = gesture.kind === "create" ? MIN_CREATE_SPAN : 0.005;
            if (next.right - next.left >= minSpan && next.bottom - next.top >= minSpan) {
                onRegionChange(next);
            }
        }
        setDraft(undefined);
    };

    const cancelGesture = () => {
        gestureRef.current = null;
        setDraft(undefined);
    };

    const seekTo = (nextSeconds: number) => {
        const maxTime = Math.max(0, duration - 0.001);
        const clamped = clamp(nextSeconds, 0, maxTime);
        if (videoRef.current) videoRef.current.currentTime = clamped;
        setTime(clamped);
    };

    const seekFromPointer = (clientX: number) => {
        const bounds = trackRef.current?.getBoundingClientRect();
        if (!bounds || !bounds.width || duration <= 0) return;
        const ratio = clamp((clientX - bounds.left) / bounds.width, 0, 1);
        seekTo(ratio * duration);
    };

    const togglePlay = () => {
        const video = videoRef.current;
        if (!video) return;
        if (video.paused || video.ended) {
            if (video.ended) video.currentTime = 0;
            void video.play().catch(() => undefined);
        } else {
            video.pause();
        }
    };

    const onSelectionKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (!region) return;
        if (event.key === "Backspace" || event.key === "Delete") {
            event.preventDefault();
            onRegionChange(undefined);
            return;
        }
        const vectors: Record<string, readonly [number, number]> = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
        };
        const dir = vectors[event.key];
        if (!dir) return;
        event.preventDefault();
        const step = event.shiftKey ? 0.05 : 0.01;
        onRegionChange(moveRegion(region, dir[0] * step, dir[1] * step));
    };

    const box = draft ?? region;
    const isCreating = gestureRef.current?.kind === "create";
    const progress = duration > 0 ? clamp(time / duration, 0, 1) : 0;

    return (
        <div className="space-y-3">
            <div className="relative flex min-h-56 items-center justify-center overflow-hidden rounded-[var(--r-lg)] px-6 py-5" style={STAGE_STYLE}>
                {src && !failed ? (
                    <>
                        {!box && aspectRatio > 0 ? (
                            <div
                                className="pointer-events-none absolute top-3 left-1/2 z-10 inline-flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-[var(--fs-label)] whitespace-nowrap text-muted-foreground backdrop-blur-md"
                                style={HINT_STYLE}
                            >
                                <SquareDashed className="size-3.5 shrink-0 text-foreground/75" aria-hidden />
                                拖拽框选字幕区域
                            </div>
                        ) : null}
                        <div
                            ref={frameRef}
                            className="relative rounded-[var(--r-md)]"
                            style={{
                                ...FRAME_SHADOW_STYLE,
                                width: `min(100%, ${44 * (aspectRatio || 16 / 9)}vh)`,
                                aspectRatio: aspectRatio || 16 / 9,
                            }}
                        >
                            <div className="pointer-events-none relative size-full overflow-hidden rounded-[var(--r-md)] bg-black">
                                <video
                                    ref={videoRef}
                                    src={src}
                                    playsInline
                                    muted
                                    preload="auto"
                                    aria-label="源视频预览"
                                    className="block size-full object-contain"
                                    onLoadedMetadata={({ currentTarget: video }) => {
                                        if (video.videoWidth && video.videoHeight) {
                                            setAspectRatio(video.videoWidth / video.videoHeight);
                                            onResolutionChange?.({ width: video.videoWidth, height: video.videoHeight });
                                        }
                                        if (Number.isFinite(video.duration) && video.duration > 0) {
                                            setDuration(video.duration);
                                            onDurationChange(Math.round(video.duration * 1000));
                                        }
                                    }}
                                    onTimeUpdate={({ currentTarget: video }) => {
                                        if (!playing) setTime(video.currentTime);
                                    }}
                                    onPlay={() => setPlaying(true)}
                                    onPause={() => setPlaying(false)}
                                    onEnded={() => {
                                        setPlaying(false);
                                        if (videoRef.current) setTime(videoRef.current.duration || duration);
                                    }}
                                    onError={() => setFailed(true)}
                                />
                                {box ? (
                                    <div
                                        aria-hidden
                                        className="pointer-events-none absolute"
                                        style={{
                                            ...regionRectStyle(box),
                                            boxShadow: "0 0 0 100vmax rgb(0 0 0 / 48%)",
                                        }}
                                    />
                                ) : null}
                            </div>

                            {aspectRatio > 0 ? (
                                <div
                                    className="absolute inset-0 cursor-crosshair touch-none select-none"
                                    onPointerDown={(event) => {
                                        if (event.target !== event.currentTarget) return;
                                        startGesture(event, (start) => ({ kind: "create", pointerId: event.pointerId, start }));
                                    }}
                                    onPointerMove={moveGesture}
                                    onPointerUp={finishGesture}
                                    onPointerCancel={cancelGesture}
                                    onLostPointerCapture={cancelGesture}
                                >
                                    {box ? (
                                        <div
                                            role="group"
                                            tabIndex={0}
                                            aria-label="字幕擦除选区"
                                            className={`absolute border-2 border-white outline-none focus-visible:ring-2 focus-visible:ring-ring ${isCreating ? "pointer-events-none" : "cursor-move"}`}
                                            style={{
                                                ...regionRectStyle(box),
                                                boxShadow: "0 0 0 1px rgb(0 0 0 / 0.38), inset 0 0 0 1px rgb(0 0 0 / 0.18)",
                                            }}
                                            onPointerDown={(event) => {
                                                if (event.target !== event.currentTarget) return;
                                                startGesture(event, (origin) => ({ kind: "move", pointerId: event.pointerId, origin, initial: box }));
                                            }}
                                            onPointerMove={moveGesture}
                                            onPointerUp={finishGesture}
                                            onPointerCancel={cancelGesture}
                                            onLostPointerCapture={cancelGesture}
                                            onKeyDown={onSelectionKeyDown}
                                        >
                                            {!isCreating
                                                ? GRIPS.map(({ name, cursor, vector }) => (
                                                      <button
                                                          key={name}
                                                          type="button"
                                                          tabIndex={-1}
                                                          aria-label={`调整选区 ${name}`}
                                                          className="absolute size-2.5 rounded-full border border-black/55 bg-white shadow-xs transition-transform duration-150 hover:scale-125 motion-reduce:transition-none"
                                                          style={{
                                                              left: `${(vector[0] + 1) * 50}%`,
                                                              top: `${(vector[1] + 1) * 50}%`,
                                                              transform: "translate(-50%, -50%)",
                                                              cursor,
                                                          }}
                                                          onPointerDown={(event) => startGesture(event, (origin) => ({ kind: "resize", pointerId: event.pointerId, origin, initial: box, grip: vector }))}
                                                          onPointerMove={moveGesture}
                                                          onPointerUp={finishGesture}
                                                          onPointerCancel={cancelGesture}
                                                          onLostPointerCapture={cancelGesture}
                                                      />
                                                  ))
                                                : null}
                                        </div>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                    </>
                ) : (
                    <p className="grid h-40 place-items-center text-[var(--fs-ui)] text-muted-foreground" role="status">
                        {failed ? "源视频预览加载失败" : "正在加载源视频…"}
                    </p>
                )}
            </div>

            {duration > 0 && !failed ? (
                <div className="flex items-center gap-2.5 rounded-[var(--r-lg)] bg-surface-tertiary px-2.5 py-1.5">
                    <button
                        type="button"
                        aria-label={playing ? "暂停预览" : "播放预览"}
                        onClick={togglePlay}
                        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--r-md)] text-foreground/85 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    </button>

                    <div
                        ref={trackRef}
                        role="slider"
                        tabIndex={0}
                        aria-label="预览时间"
                        aria-valuemin={0}
                        aria-valuemax={Number(duration.toFixed(2))}
                        aria-valuenow={Number(time.toFixed(2))}
                        aria-valuetext={formatCompactTime(time)}
                        className="group relative flex h-7 min-w-24 flex-1 cursor-pointer touch-none items-center select-none rounded-[var(--r-xs)] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onPointerDown={(event) => {
                            if (event.button !== 0 || !event.isPrimary) return;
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
                            if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                                event.preventDefault();
                                seekTo(time - (event.shiftKey ? 2 : 0.2));
                            } else if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                                event.preventDefault();
                                seekTo(time + (event.shiftKey ? 2 : 0.2));
                            } else if (event.key === "Home") {
                                event.preventDefault();
                                seekTo(0);
                            } else if (event.key === "End") {
                                event.preventDefault();
                                seekTo(duration);
                            } else if (event.key === " ") {
                                event.preventDefault();
                                togglePlay();
                            }
                        }}
                    >
                        <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/15">
                            <div className="h-full rounded-full bg-foreground/85" style={{ width: `${progress * 100}%` }} />
                        </div>
                        <span
                            aria-hidden
                            className="pointer-events-none absolute size-3 -translate-x-1/2 rounded-full bg-foreground shadow-xs ring-2 ring-background transition-transform duration-150 group-hover:scale-110 motion-reduce:transition-none"
                            style={{ left: `${progress * 100}%` }}
                        />
                    </div>

                    <span className="shrink-0 font-mono text-[var(--fs-label)] text-muted-foreground tabular-nums">
                        {formatCompactTime(time)} <span className="opacity-45">/</span> {formatCompactTime(duration)}
                    </span>

                    <span aria-hidden className="h-3.5 w-px shrink-0 bg-foreground/10" />

                    <button
                        type="button"
                        disabled={!region}
                        onClick={() => onRegionChange(undefined)}
                        className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--r-md)] px-2 text-[var(--fs-caption)] text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                    >
                        <RotateCcw className="size-3.5" aria-hidden />
                        清除选区
                    </button>
                </div>
            ) : null}
        </div>
    );
}
