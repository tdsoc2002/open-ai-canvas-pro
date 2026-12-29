import { useEffect, useState } from "react";
import { Button } from "antd";
import { AlertCircle, AlertTriangle, CheckCircle2, LoaderCircle, XCircle } from "@/components/ui/icons";

import { CanvasImagePreview } from "@/components/canvas/canvas-image-preview";
import { TaskOriginalDownload } from "@/components/task-original-download";
import { TaskDetailItem } from "./canvas-project-feedback";
import { doubaoAudioDialectOptions, doubaoAudioLanguageOptions, doubaoAudioVoiceOptions, openAIAudioVoiceOptions } from "@/lib/audio-generation";
import { generationErrorMessage, generationErrorPresentation } from "@/lib/generation-error";
import { canCancelGenerationTask, deliveryAttentionLabel, generationTaskShowsProgress, generationTaskStageLabel, generationTaskStatusLabel, isGenerationTaskSubmissionUncertain, mediaDeliverySummary } from "@/lib/generation-task-display";
import { formatVideoResolutionLabel } from "@/lib/video-generation-options";
import type { GenerationTask, TaskLog } from "@/services/api/task-center";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { VideoPlayer } from "@/components/video-player";
import { AppModal } from "@/components/ui/product/app-modal";
import { modelDisplayName, useEffectiveConfig } from "@/stores/use-config-store";
import { resolveMediaUrl } from "@/services/file-storage";

const audioVoiceLabelById = new Map([...doubaoAudioVoiceOptions, ...openAIAudioVoiceOptions].map((item) => [item.value, item.label]));
const audioLanguageLabelById = new Map(doubaoAudioLanguageOptions.map((item) => [item.value, item.label]));
const audioDialectLabelById = new Map(doubaoAudioDialectOptions.map((item) => [item.value, item.label]));

type TaskOutcomePresentation = {
    tone: "error" | "warning" | "success" | "active";
    title: string;
    reason?: string;
    refundNote?: string;
};

function taskOutcomePresentation(task: GenerationTask): TaskOutcomePresentation {
    const refundNote = task.billing?.status === "refunded" ? "本次预留积分已自动退回" : undefined;
    if (isGenerationTaskSubmissionUncertain(task)) {
        return {
            tone: "warning",
            title: "提交结果待确认",
            reason: task.error ? generationErrorMessage(task.error) : "为避免重复扣费，系统未自动重试，请稍后刷新查看最终结果。",
        };
    }
    if (task.status === "cancelled") {
        return {
            tone: "warning",
            title: "已取消",
            reason: task.error && task.error !== "任务已取消" ? generationErrorMessage(task.error) : "本次请求已取消。",
            refundNote,
        };
    }
    if (task.status === "failed") {
        if (task.canRecoverMedia) {
            return {
                tone: "warning",
                title: "作品保存未完成",
                reason: `${mediaDeliverySummary(task.status, task.mediaStage, task.error) || "作品已生成"}。可在节点上点击「重新保存」，不会重复扣费或重新生成。`,
            };
        }
        const hint = generationErrorPresentation(generationErrorMessage(task.error));
        return {
            tone: "error",
            title: task.mediaStage ? generationTaskStatusLabel(task) : hint.title,
            reason: task.mediaStage ? mediaDeliverySummary(task.status, task.mediaStage, task.error) : hint.description,
            refundNote,
        };
    }
    if (task.status === "succeeded") {
        const attention = deliveryAttentionLabel(task.mediaStage);
        if (attention) {
            return { tone: "warning", title: generationTaskStatusLabel(task), reason: attention };
        }
        return { tone: "success", title: "生成成功" };
    }
    const stage = generationTaskStageLabel(task);
    const progress = generationTaskShowsProgress(task) ? ` · ${Math.min(100, Math.round(task.progress ?? 0))}%` : "";
    return {
        tone: "active",
        title: `${stage}${progress}`,
    };
}

type CanvasProjectStatusDialogsProps = {
    theme: { node: { stroke: string; panel: string; muted: string; fill: string } };
    task: GenerationTask | null;
    taskLogs?: TaskLog[];
    taskLoading?: boolean;
    onCloseTask: () => void;
    onCancelTask?: (task: GenerationTask) => void;
    previewNode: CanvasNodeData | null;
    onClosePreview: () => void;
    clearConfirmOpen: boolean;
    onCancelClear: () => void;
    onConfirmClear: () => void;
};

export function CanvasProjectStatusDialogs({ theme, task, previewNode, clearConfirmOpen, onCloseTask, onCancelTask, onClosePreview, onCancelClear, onConfirmClear }: CanvasProjectStatusDialogsProps) {
    const config = useEffectiveConfig();
    const outcome = task ? taskOutcomePresentation(task) : null;
    const detail = task ? parseTaskUserDetails(task) : null;
    const toneVar = outcome?.tone === "error" ? "var(--status-error)" : outcome?.tone === "warning" ? "var(--status-warning)" : outcome?.tone === "success" ? "var(--status-success)" : "var(--status-loading)";
    const OutcomeIcon = outcome?.tone === "error" ? AlertCircle : outcome?.tone === "warning" ? AlertTriangle : outcome?.tone === "success" ? CheckCircle2 : LoaderCircle;

    return (
        <>
            <AppModal title="任务详情" open={Boolean(task)} footer={null} width="min(520px, calc(100vw - 32px))" onCancel={onCloseTask} centered>
                {task && outcome && detail ? (
                    <div className="space-y-3.5 text-sm">
                        <div
                            role={outcome.tone === "error" || outcome.tone === "warning" ? "alert" : "status"}
                            className="flex items-start gap-2.5 rounded-lg border p-3"
                            style={{
                                borderColor: `color-mix(in srgb, ${toneVar} 28%, ${theme.node.stroke})`,
                                background: `color-mix(in srgb, ${toneVar} 8%, ${theme.node.panel})`,
                            }}
                        >
                            <OutcomeIcon className={`mt-0.5 size-4 shrink-0${outcome.tone === "active" ? " animate-spin" : ""}`} style={{ color: toneVar }} aria-hidden="true" />
                            <div className="min-w-0 space-y-1">
                                <div className="text-xs font-semibold leading-5">{outcome.title}</div>
                                {outcome.reason ? <div className="text-xs leading-5 opacity-85">{outcome.reason}</div> : null}
                                {outcome.refundNote ? (
                                    <div className="text-[var(--fs-label)] leading-4" style={{ color: theme.node.muted }}>
                                        {outcome.refundNote}
                                    </div>
                                ) : null}
                            </div>
                        </div>

                        <div className="grid grid-cols-2 gap-x-5 gap-y-3 rounded-lg border p-3" style={{ borderColor: theme.node.stroke, background: theme.node.panel }}>
                            <TaskDetailItem label="模型" value={task.model ? modelDisplayName(config, task.model) : "默认模型"} />
                            <TaskDetailItem label="请求时间" value={formatTaskTime(task.createdAt)} />
                            {detail.rows.map((field) => (
                                <TaskDetailItem key={field.label} label={field.label} value={field.value} />
                            ))}
                        </div>

                        {detail.userPrompt ? (
                            <div>
                                <div className="mb-1.5 text-xs font-semibold" style={{ color: theme.node.muted }}>
                                    提示词
                                </div>
                                <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg p-3 text-xs leading-5" style={{ background: theme.node.fill }}>
                                    {detail.userPrompt}
                                </div>
                            </div>
                        ) : null}

                        {task.archivedOutputs?.length ? (
                            <div className="flex flex-wrap gap-2">
                                {task.archivedOutputs.map((output, _, outputs) => (
                                    <TaskOriginalDownload key={output.outputIndex} resourceId={output.resourceId} number={task.status !== "succeeded" || outputs.length > 1 || output.outputIndex > 0 ? output.outputIndex + 1 : undefined} />
                                ))}
                            </div>
                        ) : null}

                        {onCancelTask && canCancelGenerationTask(task) ? (
                            <div className="flex justify-end">
                                <Button danger icon={<XCircle className="size-4" />} onClick={() => onCancelTask(task)}>
                                    取消任务
                                </Button>
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </AppModal>

            <AppModal
                title="视频预览"
                open={Boolean(previewNode?.type === CanvasNodeType.Video && (previewNode.metadata?.content || previewNode.metadata?.storageKey))}
                centered
                onCancel={onClosePreview}
                footer={null}
                width="min(1200px, calc(100vw - 32px))"
                flush
                styles={{ body: { display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "84vh", overflow: "hidden", background: "var(--workspace-canvas-deep)" } }}
            >
                {previewNode?.type === CanvasNodeType.Video && (previewNode.metadata?.content || previewNode.metadata?.storageKey) ? <ResolvedCanvasVideoPreview node={previewNode} /> : null}
            </AppModal>

            {previewNode?.type === CanvasNodeType.Image && (previewNode.metadata?.content || previewNode.metadata?.storageKey) ? (
                <CanvasImagePreview src={previewNode.metadata.content} storageKey={previewNode.metadata.storageKey} alt={previewNode.title || "图片"} onClose={onClosePreview} />
            ) : null}

            <AppModal title="清空画布？" open={clearConfirmOpen} width={440} centered onCancel={onCancelClear} cancelText="取消" okText="清空" okButtonProps={{ danger: true }} onOk={onConfirmClear}>
                <p className="m-0 text-[var(--fs-ui)] text-muted-foreground">这会删除当前画布上的所有节点和连线。</p>
            </AppModal>
        </>
    );
}

function ResolvedCanvasVideoPreview({ node }: { node: CanvasNodeData }) {
    const [src, setSrc] = useState(node.metadata?.storageKey ? "" : node.metadata?.content || "");
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        setSrc(node.metadata?.storageKey ? "" : node.metadata?.content || "");
        setFailed(false);
        void resolveMediaUrl(node.metadata?.storageKey, node.metadata?.content || "")
            .then((url) => {
                if (!cancelled) {
                    setSrc(url);
                    setFailed(!url);
                }
            })
            .catch(() => {
                if (!cancelled) setFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [node.metadata?.content, node.metadata?.storageKey]);

    if (failed) return <div className="grid min-h-72 w-full place-items-center text-sm text-white/55">视频地址获取失败，请关闭后重试</div>;
    if (!src) return <div className="grid min-h-72 w-full place-items-center text-sm text-white/55">正在加载视频…</div>;
    return <VideoPlayer src={src} mimeType={node.metadata?.mimeType} title={node.title || "视频预览"} hasAudio={typeof node.metadata?.hasAudio === "boolean" ? node.metadata.hasAudio : undefined} className="max-h-[84vh] max-w-full bg-black" />;
}

const TOOL_OPERATION_LABELS: Record<string, string> = {
    image_upscale: "图片超分",
    video_enhance: "视频画质增强",
    video_depth: "视频景深",
    video_subtitle_erase: "视频去字幕",
};

function parseTaskUserDetails(task: GenerationTask) {
    const rows: Array<{ label: string; value: string }> = [];
    const seen = new Set<string>();
    const add = (label: string, value: unknown) => {
        if (value === undefined || value === null || value === "" || seen.has(label)) return;
        seen.add(label);
        rows.push({ label, value: String(value) });
    };

    let input: Record<string, unknown> = {};
    if (task.inputJson) {
        try {
            input = asRecord(JSON.parse(task.inputJson));
        } catch {
            input = {};
        }
    }

    const metadata = asRecord(input.metadata);
    const upscale = asRecord(metadata.imageUpscale);
    const workbench = asRecord(input.workbench);
    const params = Object.keys(asRecord(input.generationParameters)).length ? asRecord(input.generationParameters) : Object.keys(asRecord(workbench.parameters)).length ? asRecord(workbench.parameters) : asRecord(input.config);

    const toolKey = String(task.operation || metadata.videoEditOperation || (Object.keys(upscale).length ? "image_upscale" : ""));
    const toolLabel = TOOL_OPERATION_LABELS[toolKey];
    if (toolLabel) add("功能", toolLabel);

    if (typeof upscale.multiple === "number" || typeof upscale.multiple === "string") {
        add("放大倍数", `${upscale.multiple}×`);
    }
    if (typeof upscale.targetResolution === "string" && upscale.targetResolution.trim()) {
        add("目标分辨率", upscale.targetResolution.trim().toUpperCase());
    }

    const providerOptions = asRecord(metadata.providerOptions);
    for (const entry of Object.values(providerOptions)) {
        const optionRecord = asRecord(entry);
        if (typeof optionRecord.scale === "number") add("放大倍数", `${optionRecord.scale}×`);
        if (typeof optionRecord.fps === "number") add("目标帧率", `${optionRecord.fps} fps`);
    }

    const ratio = formatSizeOrRatio(params.aspect_ratio ?? params.aspectRatio ?? params.ratio ?? params.size);
    if (ratio) add("比例 / 尺寸", ratio);

    const rawResolution = params.vquality ?? params.resolution ?? params.imageResolution ?? (typeof params.quality === "string" && /k$/i.test(params.quality.trim()) ? params.quality : undefined);
    const resolution = formatResolutionValue(rawResolution);
    if (resolution && resolution !== ratio) add("分辨率", resolution);

    if (typeof params.quality === "string" && params.quality.trim() && !/k$/i.test(params.quality.trim())) {
        add("画质", automaticText(params.quality.trim()));
    }

    const rawSeconds = params.videoSeconds ?? params.seconds;
    if (rawSeconds !== undefined && rawSeconds !== null && rawSeconds !== "") {
        const text = String(rawSeconds).trim();
        add("时长", /^(auto|adaptive|0|-1)$/i.test(text) ? "自动" : `${text} 秒`);
    }

    if (typeof params.count === "number" && params.count > 1) {
        add("生成数量", `${params.count}`);
    }
    if (typeof params.outputFormat === "string" && params.outputFormat.trim()) {
        add("格式", params.outputFormat.trim().toUpperCase());
    }
    if (booleanLabel(params.transparentBackground) === "开启") {
        add("透明背景", "开启");
    }
    add("生成声音", booleanLabel(params.videoGenerateAudio ?? params.generateAudio));
    if (booleanLabel(params.videoWatermark ?? params.watermark) === "开启") {
        add("水印", "开启");
    }
    if (typeof params.audioVoice === "string" && params.audioVoice.trim()) {
        const voice = params.audioVoice.trim();
        add("音色", audioVoiceLabelById.get(voice) || voice);
    }
    if (typeof params.audioFormat === "string" && params.audioFormat.trim()) {
        const format = params.audioFormat.trim();
        add("音频格式", format.toLowerCase() === "ogg_opus" ? "OGG Opus" : format.toUpperCase());
    }
    if (params.audioSpeed !== undefined && params.audioSpeed !== null && params.audioSpeed !== "") {
        add("语速", `${params.audioSpeed}×`);
    }
    if (typeof params.audioLanguage === "string" && params.audioLanguage.trim()) {
        const lang = params.audioLanguage.trim();
        add("语言", audioLanguageLabelById.get(lang) || lang);
    }
    if (typeof params.audioDialect === "string" && params.audioDialect.trim()) {
        const dialect = params.audioDialect.trim();
        add("方言", audioDialectLabelById.get(dialect) || dialect);
    }

    const prompt = (task.prompt || "").trim();
    const isAutoToolPrompt = Boolean(toolLabel) && (!prompt || prompt === "AI 超分" || /^画质增强(?:（[^）]+）)?$/.test(prompt) || prompt === toolLabel);
    return {
        rows,
        userPrompt: isAutoToolPrompt ? "" : prompt,
    };
}

function automaticText(value: string) {
    return /^(auto|adaptive|any)$/i.test(value) ? "自动" : value;
}

function formatSizeOrRatio(value: unknown) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const text = String(value).trim();
    if (!text) return "";
    if (/^(auto|adaptive|any)$/i.test(text)) return "自适应";
    if (/^[1-9]\d{0,5}\s*[x×]\s*[1-9]\d{0,5}$/i.test(text)) return text.replace(/\s*[x×]\s*/i, " × ");
    return text;
}

function formatResolutionValue(value: unknown) {
    if (typeof value !== "string" && typeof value !== "number") return "";
    const text = String(value).trim();
    if (!text) return "";
    if (/^(auto|adaptive|any)$/i.test(text)) return "自动";
    if (/^[1-9]\d?(?:\.\d)?k$/i.test(text)) return text.toUpperCase();
    if (/^[1-9]\d{0,4}(?:p[竖横]?)?$/i.test(text)) return formatVideoResolutionLabel(text);
    if (/^[1-9]\d{0,5}\s*[x×]\s*[1-9]\d{0,5}$/i.test(text)) return text.replace(/\s*[x×]\s*/i, " × ");
    return text;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function booleanLabel(value: unknown) {
    if (value === true || value === "true") return "开启";
    if (value === false || value === "false") return "关闭";
    return "";
}

function formatTaskTime(value?: string) {
    if (!value) return "未记录";
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value;
}
