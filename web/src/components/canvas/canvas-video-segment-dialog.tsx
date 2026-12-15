import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Input, InputNumber } from "antd";
import { nanoid } from "nanoid";
import { Pause, Play, RotateCcw } from "@/components/ui/icons";

import { AppModal } from "@/components/ui/product/app-modal";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { ModelPicker } from "@/components/model-picker";
import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { listVideoReferenceModels, videoReferenceOperationError, videoReferenceSegmentError } from "@/lib/canvas/canvas-video-regeneration";
import { modelCompatibilityError, type ModelRequirements } from "@/lib/model-selection";
import { resolveVideoMediaUrl } from "@/services/file-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";
import { useCanvasPromptPreferencesStore } from "@/stores/canvas/use-canvas-prompt-preferences-store";
import { CanvasPromptFontSizeControl } from "./canvas-prompt-font-size-control";
import { CanvasToolComposer } from "./canvas-tool-composer";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";

export type CanvasVideoSegmentItem = { id: string; startMs: number; endMs: number; sourceNodeId?: string; sourceStorageKey?: string; sourceUrl?: string };
type VideoSegmentOperation = "reference_to_video" | "inpaint";
export type CanvasVideoSegmentParams = { startMs: number; endMs: number } & ({ mode: "audio" } | { mode: "video"; prompt: string; segments: CanvasVideoSegmentItem[]; model: string; operation: VideoSegmentOperation });

type Props = { node: CanvasNodeData; open: boolean; mode: "audio" | "video"; config: AiConfig; onClose: () => void; onConfirm: (params: CanvasVideoSegmentParams) => void };
type TrimDrag = { kind: "seek" | "start" | "end"; pointerId: number };

const MIN_SEGMENT_SECONDS = 0.1;

const videoUseOptions: { value: VideoSegmentOperation; label: string }[] = [
    { value: "reference_to_video", label: "作为参考" },
    { value: "inpaint", label: "编辑原片" },
];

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

function formatCompactTime(seconds: number) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const totalTenths = Math.round(safe * 10);
    const mins = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function CanvasVideoSegmentDialog({ node, open, mode, config, onClose, onConfirm }: Props) {
    const fontSize = useCanvasPromptPreferencesStore((state) => state.fontSize);
    const player = useRef<HTMLVideoElement>(null);
    const trackRef = useRef<HTMLDivElement>(null);
    const dragRef = useRef<TrimDrag | null>(null);
    const submitted = useRef(false);
    const [url, setUrl] = useState("");
    const [error, setError] = useState("");
    const [aspectRatio, setAspectRatio] = useState(0);
    const [resolution, setResolution] = useState<{ width: number; height: number } | null>(null);
    const [duration, setDuration] = useState(0);
    const [time, setTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState(0);
    const [prompt, setPrompt] = useState("");
    const [preferredOperation, setOperation] = useCanvasToolPreference("video-segment-operation");
    const operation = videoUseOptions.find((item) => item.value === preferredOperation)?.value ?? "reference_to_video";
    const [model, setModel] = useCanvasToolPreference(`video-segment-${operation}-model`);

    useEffect(() => {
        if (!open) return;
        let active = true;
        submitted.current = false;
        setUrl("");
        setError("");
        setAspectRatio(0);
        setResolution(null);
        setStart(0);
        setEnd(0);
        setDuration(0);
        setTime(0);
        setPlaying(false);
        setPrompt("");
        void resolveVideoMediaUrl(node.metadata?.storageKey, node.metadata?.content || "")
            .then((source) => {
                if (active) {
                    setUrl(source);
                    if (!source) setError("视频不可用，请重新选择素材");
                }
            })
            .catch((cause) => {
                if (active) setError(cause instanceof Error ? cause.message : "读取视频失败");
            });
        return () => {
            active = false;
        };
    }, [open, node.id, node.metadata?.storageKey, node.metadata?.content]);

    useEffect(() => {
        if (!playing) return;
        let frameId = 0;
        const sync = () => {
            const video = player.current;
            if (video) {
                if (end > 0 && video.currentTime >= end) {
                    video.pause();
                    video.currentTime = end;
                    setTime(end);
                    return;
                }
                setTime(video.currentTime);
            }
            frameId = requestAnimationFrame(sync);
        };
        frameId = requestAnimationFrame(sync);
        return () => cancelAnimationFrame(frameId);
    }, [playing, end]);

    const requirements = useMemo<ModelRequirements>(
        () => ({
            capability: "video",
            input: { textCount: 1, imageCount: 0, videoCount: 1, audioCount: 0, characterCount: 0 },
            videoOperation: operation,
        }),
        [operation],
    );
    const models = useMemo(
        () => listVideoReferenceModels(config).filter((candidate) => !videoReferenceOperationError({ ...config, model: candidate }, operation) && !modelCompatibilityError(config, candidate, requirements)),
        [config, operation, requirements],
    );
    const modelFilter = useCallback((candidate: string) => models.includes(candidate), [models]);
    const preferredModel = model && models.includes(model) ? model : config.videoModel || config.model;
    const selectedModel = models.includes(preferredModel) ? preferredModel : "";
    const editing = operation === "inpaint";
    const usageLabel = editing ? "视频编辑" : "参考视频生成";
    const submitLabel = editing ? "创建视频编辑节点" : "创建参考生成节点";
    const range = { startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) };
    const validRange = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration && end - start >= MIN_SEGMENT_SECONDS;
    const modelIssue = selectedModel ? "" : models.length ? `请选择支持${usageLabel}的模型` : `暂无支持${usageLabel}的可用模型`;
    const segmentIssue = selectedModel && validRange ? videoReferenceSegmentError({ ...config, model: selectedModel }, range.endMs - range.startMs, operation) : "";
    const confirmDisabled = !validRange || Boolean(error) || (mode === "video" && Boolean(modelIssue || segmentIssue));

    const seekTo = (nextSeconds: number) => {
        const clamped = clamp(nextSeconds, 0, Math.max(0, duration));
        if (player.current) player.current.currentTime = clamped;
        setTime(clamped);
    };

    const previewSegment = () => {
        const video = player.current;
        if (!video || !duration) return;
        video.currentTime = start;
        setTime(start);
        void video.play().catch(() => undefined);
    };

    const togglePlay = () => {
        const video = player.current;
        if (!video || !duration) return;
        if (video.paused || video.ended) {
            if (video.currentTime < start || video.currentTime >= end - 0.04) {
                video.currentTime = start;
                setTime(start);
            }
            void video.play().catch(() => undefined);
        } else {
            video.pause();
        }
    };

    const applyTrackDrag = (kind: TrimDrag["kind"], clientX: number) => {
        const bounds = trackRef.current?.getBoundingClientRect();
        if (!bounds || !bounds.width || duration <= 0) return;
        const seconds = clamp((clientX - bounds.left) / bounds.width, 0, 1) * duration;
        if (kind === "start") {
            const next = clamp(seconds, 0, Math.max(0, end - MIN_SEGMENT_SECONDS));
            setStart(next);
            seekTo(next);
        } else if (kind === "end") {
            const next = clamp(seconds, Math.min(duration, start + MIN_SEGMENT_SECONDS), duration);
            setEnd(next);
            seekTo(Math.max(0, next - 0.001));
        } else {
            seekTo(seconds);
        }
    };

    const beginTrackDrag = (event: PointerEvent<HTMLElement>, kind: TrimDrag["kind"]) => {
        if (event.button !== 0 || !event.isPrimary || !duration || dragRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        dragRef.current = { kind, pointerId: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
        if (player.current && !player.current.paused) player.current.pause();
        applyTrackDrag(kind, event.clientX);
    };

    const moveTrackDrag = (event: PointerEvent<HTMLElement>) => {
        if (dragRef.current?.pointerId === event.pointerId) {
            applyTrackDrag(dragRef.current.kind, event.clientX);
        }
    };

    const endTrackDrag = (event: PointerEvent<HTMLElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    };

    const cancelTrackDrag = () => {
        dragRef.current = null;
    };

    const confirm = () => {
        if (submitted.current || confirmDisabled) return;
        submitted.current = true;
        onConfirm(mode === "audio" ? { mode, ...range } : { mode, ...range, segments: [{ id: nanoid(), ...range, sourceNodeId: node.id }], model: selectedModel, operation, prompt: prompt.trim() });
    };

    const width = node.metadata?.naturalWidth || resolution?.width;
    const height = node.metadata?.naturalHeight || resolution?.height;
    const startRatio = duration > 0 ? clamp(start / duration, 0, 1) : 0;
    const endRatio = duration > 0 ? clamp(end / duration, 0, 1) : 1;
    const progress = duration > 0 ? clamp(time / duration, 0, 1) : 0;
    const fullSelected = duration > 0 && start < 0.01 && Math.abs(end - duration) < 0.01;
    const displayDuration = Number(duration.toFixed(1));

    return (
        <AppModal
            open={open}
            onCancel={onClose}
            title={mode === "video" ? "使用视频" : "提取声音样本"}
            width={660}
            centered
            destroyOnHidden
            footer={mode === "video" ? null : undefined}
            okText="保存声音样本"
            okButtonProps={{ disabled: confirmDisabled }}
            onOk={confirm}
        >
            <div className="space-y-3">
                {mode === "video" ? <SegmentedControl ariaLabel="视频用途" value={operation} onChange={setOperation} options={videoUseOptions} block /> : null}

                <div className="flex flex-wrap items-center gap-2 text-[var(--fs-caption)]">
                    {width && height ? (
                        <InfoChip>
                            {width} × {height}
                        </InfoChip>
                    ) : null}
                    {duration > 0 ? <InfoChip>总长 {duration.toFixed(1)} 秒</InfoChip> : null}
                    {validRange ? <InfoChip active>已选 {(end - start).toFixed(1)} 秒</InfoChip> : null}
                    {mode === "audio" ? <InfoChip>输出 MP3 声音样本</InfoChip> : null}
                </div>

                <div className="relative flex min-h-52 items-center justify-center overflow-hidden rounded-[var(--r-lg)] px-6 py-5" style={STAGE_STYLE}>
                    {url && !error ? (
                        <div
                            className="relative overflow-hidden rounded-[var(--r-md)] bg-black"
                            style={{
                                ...FRAME_SHADOW_STYLE,
                                width: `min(100%, ${38 * (aspectRatio || 16 / 9)}vh)`,
                                aspectRatio: aspectRatio || 16 / 9,
                            }}
                        >
                            <video
                                ref={player}
                                src={url}
                                playsInline
                                preload="metadata"
                                aria-label="源视频预览"
                                className="block size-full cursor-pointer object-contain"
                                onClick={togglePlay}
                                onLoadedMetadata={(event) => {
                                    const video = event.currentTarget;
                                    if (video.videoWidth && video.videoHeight) {
                                        setAspectRatio(video.videoWidth / video.videoHeight);
                                        setResolution({ width: video.videoWidth, height: video.videoHeight });
                                    }
                                    const value = video.duration;
                                    if (Number.isFinite(value) && value > 0) {
                                        setDuration(value);
                                        setEnd(value);
                                    } else {
                                        setError("无法读取视频时长");
                                    }
                                }}
                                onTimeUpdate={(event) => {
                                    if (!playing) setTime(event.currentTarget.currentTime);
                                }}
                                onPlay={() => setPlaying(true)}
                                onPause={() => setPlaying(false)}
                                onEnded={() => setPlaying(false)}
                                onError={() => setError("视频预览失败，请检查素材")}
                            />
                        </div>
                    ) : (
                        <p role={error ? "alert" : "status"} className="grid h-40 place-items-center text-[var(--fs-ui)] text-muted-foreground">
                            {error || "正在读取视频…"}
                        </p>
                    )}
                </div>

                <div className="space-y-2 rounded-[var(--r-lg)] bg-surface-tertiary px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                        <button
                            type="button"
                            disabled={!duration}
                            aria-label={playing ? "暂停预览" : "播放所选片段"}
                            onClick={togglePlay}
                            className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-[var(--r-md)] text-foreground/85 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                        >
                            {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                        </button>

                        <div
                            ref={trackRef}
                            className="relative flex h-7 min-w-24 flex-1 cursor-pointer touch-none items-center select-none"
                            onPointerDown={(event) => beginTrackDrag(event, "seek")}
                            onPointerMove={moveTrackDrag}
                            onPointerUp={endTrackDrag}
                            onPointerCancel={cancelTrackDrag}
                            onLostPointerCapture={cancelTrackDrag}
                        >
                            <div className="h-1.5 w-full rounded-full bg-foreground/12" />
                            {duration > 0 ? (
                                <>
                                    <div
                                        aria-hidden
                                        className="pointer-events-none absolute top-1/2 h-4 -translate-y-1/2 rounded-[var(--r-xs)] bg-foreground/14 ring-1 ring-foreground/35 ring-inset"
                                        style={{
                                            left: `${startRatio * 100}%`,
                                            width: `${Math.max(0, endRatio - startRatio) * 100}%`,
                                        }}
                                    />
                                    <span aria-hidden className="pointer-events-none absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary shadow-xs" style={{ left: `${progress * 100}%` }} />
                                    <button
                                        type="button"
                                        aria-label="调整片段起点"
                                        style={{ left: `${startRatio * 100}%` }}
                                        className="absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full bg-foreground shadow-xs ring-2 ring-background transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                                        onPointerDown={(event) => beginTrackDrag(event, "start")}
                                        onPointerMove={moveTrackDrag}
                                        onPointerUp={endTrackDrag}
                                        onPointerCancel={cancelTrackDrag}
                                        onLostPointerCapture={cancelTrackDrag}
                                        onKeyDown={(event) => {
                                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                                            event.preventDefault();
                                            const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 1 : 0.1);
                                            const next = clamp(start + delta, 0, Math.max(0, end - MIN_SEGMENT_SECONDS));
                                            setStart(next);
                                            seekTo(next);
                                        }}
                                    />
                                    <button
                                        type="button"
                                        aria-label="调整片段终点"
                                        style={{ left: `${endRatio * 100}%` }}
                                        className="absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full bg-foreground shadow-xs ring-2 ring-background transition-transform duration-150 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
                                        onPointerDown={(event) => beginTrackDrag(event, "end")}
                                        onPointerMove={moveTrackDrag}
                                        onPointerUp={endTrackDrag}
                                        onPointerCancel={cancelTrackDrag}
                                        onLostPointerCapture={cancelTrackDrag}
                                        onKeyDown={(event) => {
                                            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                                            event.preventDefault();
                                            const delta = (event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 1 : 0.1);
                                            const next = clamp(end + delta, Math.min(duration, start + MIN_SEGMENT_SECONDS), duration);
                                            setEnd(next);
                                            seekTo(Math.max(0, next - 0.001));
                                        }}
                                    />
                                </>
                            ) : null}
                        </div>

                        <span className="shrink-0 font-mono text-[var(--fs-label)] text-muted-foreground tabular-nums">
                            {formatCompactTime(time)} <span className="opacity-45">/</span> {duration ? formatCompactTime(duration) : "--:--.-"}
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-foreground/8 pt-2">
                        <div className="flex flex-wrap items-center gap-2 text-[var(--fs-caption)] text-muted-foreground">
                            <label className="inline-flex items-center gap-1.5">
                                起点
                                <InputNumber
                                    size="small"
                                    controls={false}
                                    aria-label="片段起点（秒）"
                                    disabled={!duration}
                                    min={0}
                                    max={Number(Math.max(0, end - MIN_SEGMENT_SECONDS).toFixed(1))}
                                    step={0.1}
                                    precision={1}
                                    value={Number(start.toFixed(1))}
                                    className="w-16 font-mono tabular-nums"
                                    onChange={(value) => {
                                        const next = clamp(value ?? 0, 0, Math.max(0, end - MIN_SEGMENT_SECONDS));
                                        setStart(next);
                                        seekTo(next);
                                    }}
                                />
                            </label>
                            <span aria-hidden className="opacity-40">
                                —
                            </span>
                            <label className="inline-flex items-center gap-1.5">
                                终点
                                <InputNumber
                                    size="small"
                                    controls={false}
                                    aria-label="片段终点（秒）"
                                    disabled={!duration}
                                    min={Number(Math.min(duration, start + MIN_SEGMENT_SECONDS).toFixed(1))}
                                    max={displayDuration}
                                    step={0.1}
                                    precision={1}
                                    value={Number(end.toFixed(1))}
                                    className="w-16 font-mono tabular-nums"
                                    onChange={(value) => {
                                        const raw = value ?? duration;
                                        const next = raw >= displayDuration ? duration : clamp(raw, Math.min(duration, start + MIN_SEGMENT_SECONDS), duration);
                                        setEnd(next);
                                        seekTo(Math.max(0, next - 0.001));
                                    }}
                                />
                                <span>秒</span>
                            </label>
                        </div>

                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={!duration}
                                onClick={previewSegment}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--r-md)] px-2.5 text-[var(--fs-caption)] text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                            >
                                <Play className="size-3.5" aria-hidden />
                                预览起点
                            </button>
                            <button
                                type="button"
                                disabled={!duration || fullSelected}
                                onClick={() => {
                                    setStart(0);
                                    setEnd(duration);
                                    seekTo(0);
                                }}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[var(--r-md)] px-2.5 text-[var(--fs-caption)] text-foreground/80 transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-35"
                            >
                                <RotateCcw className="size-3.5" aria-hidden />
                                使用全部
                            </button>
                        </div>
                    </div>
                </div>

                {mode === "video" ? (
                    <CanvasToolComposer>
                        <div className="canvas-node-composer-header">
                            <label className="flex-1 text-[var(--fs-ui)] font-medium" htmlFor="canvas-video-segment-prompt">
                                {editing ? "编辑提示词" : "参考生成提示词"}
                            </label>
                            <div className="canvas-node-composer-window-tools">
                                <CanvasPromptFontSizeControl compact />
                            </div>
                        </div>
                        <div className="canvas-node-composer-editor">
                            <Input.TextArea
                                id="canvas-video-segment-prompt"
                                variant="borderless"
                                className="canvas-node-composer-input thin-scrollbar"
                                style={{ fontSize }}
                                value={prompt}
                                onChange={(event) => setPrompt(event.target.value)}
                                autoSize={{ minRows: 2, maxRows: 4 }}
                                placeholder={editing ? "想改哪里？哪些内容要保留？" : "想参考原片的哪些动作、镜头或风格？"}
                            />
                        </div>
                        {modelIssue || segmentIssue ? (
                            <p role="status" className="text-[var(--fs-label)] text-destructive">
                                {modelIssue || segmentIssue}
                            </p>
                        ) : null}
                        <div className="canvas-node-composer-footer">
                            <div className="canvas-node-composer-model">
                                <ModelPicker
                                    className="canvas-node-composer-model-trigger"
                                    config={config}
                                    value={selectedModel}
                                    onChange={setModel}
                                    capability="video"
                                    requirements={requirements}
                                    modelFilter={modelFilter}
                                    variant="creation"
                                    showConfiguredModelName
                                    showSelectedPrice={false}
                                    fullWidth
                                />
                            </div>
                            <div className="canvas-node-composer-send-tools">
                                <SubmitButton className="canvas-node-generate-button" size="small" label={submitLabel} disabled={confirmDisabled} onClick={confirm}>
                                    {submitLabel}
                                </SubmitButton>
                            </div>
                        </div>
                    </CanvasToolComposer>
                ) : null}
            </div>
        </AppModal>
    );
}

function InfoChip({ children, active }: { children: ReactNode; active?: boolean }) {
    return <span className={`rounded-full px-2.5 py-1 ${active ? "bg-foreground/12 font-medium text-foreground" : "bg-surface-tertiary text-foreground/70"}`}>{children}</span>;
}
