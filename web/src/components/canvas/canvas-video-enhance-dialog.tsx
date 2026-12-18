import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Slider } from "antd";
import { AlertCircle, ArrowRight, RotateCcw } from "@/components/ui/icons";
import { SubmitCostBadge } from "@/components/ui/base/buttons/submit-button";

import { AppModal } from "@/components/ui/product/app-modal";
import { Callout } from "@/components/ui/product/callout";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Select } from "@/components/ui/base/select";
import { videoEnhanceProfile, videoEnhanceQuoteRequest, videoEnhanceResolutionShortEdge, videoEnhanceSourceError, type VideoEnhanceBitrateLevel, type VideoEnhanceParams } from "@/lib/canvas/canvas-video-enhance";
import { listVideoProcessingModels, videoProcessingModelLabel, videoProcessingSourceReference } from "@/lib/canvas/canvas-video-processing";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { generationErrorMessage } from "@/lib/generation-error";
import { modelQuoteDescription } from "@/lib/model-pricing";
import { compareVideoResolutions, formatVideoResolutionLabel } from "@/lib/video-generation-options";
import { quoteModel, type LogicalModelQuote } from "@/services/api/logical-models";
import { prepareBackendMediaReference } from "@/services/api/generation-task";
import { resourceIdFromFileUrl, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import type { AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";
import type { ReferenceVideo } from "@/types/media";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";

type Props = {
    node: CanvasNodeData;
    open: boolean;
    config: AiConfig;
    onClose: () => void;
    onConfirm: (params: VideoEnhanceParams, source?: ReferenceVideo) => void;
};

const bitrateLevelOptions: Array<{ label: string; value: VideoEnhanceBitrateLevel }> = [
    { label: "低", value: "low" },
    { label: "中", value: "medium" },
    { label: "高", value: "high" },
];

function estimateTargetDimensions(width: number | undefined, height: number | undefined, targetShortEdge: number) {
    if (!width || !height || width <= 0 || height <= 0 || targetShortEdge <= 0) return null;
    const sourceShort = Math.min(width, height);
    const scale = targetShortEdge / sourceShort;
    const toEven = (value: number) => Math.max(2, Math.round(value / 2) * 2);
    return width <= height ? { width: targetShortEdge, height: toEven(height * scale) } : { width: toEven(width * scale), height: targetShortEdge };
}

export function CanvasVideoEnhanceDialog(props: Props) {
    // 切换节点时重置源视频和报价，输出偏好按模型恢复。
    return props.open ? <EnhanceEditor key={props.node.id} {...props} /> : null;
}

function EnhanceEditor({ node, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = useMemo(() => listVideoProcessingModels(config, "enhance"), [config]);
    const [preferredModel, selectModel] = useCanvasToolPreference("video-enhance-model");
    const model = models.find((item) => item === preferredModel) ?? models[0] ?? "";
    const [preferredResolution, selectResolution] = useCanvasToolPreference("video-enhance-resolution", model);
    const [preferredFps, selectFps] = useCanvasToolPreference("video-enhance-fps", model);
    const [preferredBitrate, setBitrateLevel] = useCanvasToolPreference("video-enhance-bitrate", model);
    const [scale, setScale] = useState<number>();
    const [enhancementStrength, setEnhancementStrength] = useState<number>();
    const profile = useMemo(() => videoEnhanceProfile(config, model), [config, model]);
    const sourceShortEdge = Math.min(node.metadata?.naturalWidth || 0, node.metadata?.naturalHeight || 0);
    const resolutionOptions = profile.resolutions.map((value) => {
        const edge = videoEnhanceResolutionShortEdge(value);
        // 低于源视频短边的档位不会提升画质，直接禁用。
        const disabled = sourceShortEdge > 0 && edge > 0 && edge < sourceShortEdge;
        return { value, label: formatVideoResolutionLabel(value), disabled, title: disabled ? "低于源视频分辨率" : undefined };
    });
    const defaultResolution = resolutionOptions.find((item) => item.value === profile.defaultResolution && !item.disabled)?.value || resolutionOptions.find((item) => !item.disabled)?.value || "";
    const resolution = resolutionOptions.find((item) => item.value === preferredResolution && !item.disabled)?.value ?? defaultResolution;
    const userSelectFps = !profile.templateOutput && !profile.topaz && profile.processing.fpsPolicy === "user_select";
    const fpsOptions = profile.processing.fpsOptions || [];
    const fps = fpsOptions.find((value) => String(value) === preferredFps) ?? fpsOptions[0];
    const bitrateLevel = bitrateLevelOptions.find((item) => item.value === preferredBitrate)?.value ?? "medium";
    const [quoteResult, setQuoteResult] = useState<{ key: string; quote?: LogicalModelQuote; error?: string } | null>(null);
    const source = useMemo(() => videoProcessingSourceReference(node), [node]);
    const resourceId = resourceIdFromStorageKey(source.storageKey) || resourceIdFromFileUrl(source.url);
    const [sourceResult, setSourceResult] = useState<{ source: ReferenceVideo; prepared?: ReferenceVideo; error?: string } | null>(null);
    const sourceRequest = useRef<{ source: ReferenceVideo; promise: Promise<ReferenceVideo> } | null>(null);
    const preparedSource = resourceId ? { ...source, storageKey: resourceStorageKey(resourceId) } : sourceResult?.source === source ? sourceResult.prepared : undefined;
    const preparedResourceId = resourceIdFromStorageKey(preparedSource?.storageKey);

    const sourceError = videoEnhanceSourceError(node, profile.maxSourceSeconds, profile.sourceSize);
    const sourcePrepError = !profile.templateOutput && sourceResult?.source === source ? sourceResult.error : undefined;
    const needsSourcePreparation = Boolean(model && !profile.templateOutput && !sourceError && !resourceId);

    useEffect(() => {
        if (!needsSourcePreparation) return;
        const controller = new AbortController();
        if (sourceRequest.current?.source !== source) {
            sourceRequest.current = { source, promise: prepareBackendMediaReference(source) };
        }
        sourceRequest.current.promise
            .then((prepared) => {
                if (controller.signal.aborted) return;
                if (!resourceIdFromStorageKey(prepared.storageKey)) throw new Error("源视频需先保存到资源库后再处理");
                setSourceResult({ source, prepared });
            })
            .catch((error) => {
                if (!controller.signal.aborted) setSourceResult({ source, error: generationErrorMessage(error) });
            });
        return () => controller.abort();
    }, [needsSourcePreparation, source]);

    const params: VideoEnhanceParams = profile.topaz
        ? { model, resolution: "", scale, enhancementStrength }
        : profile.templateOutput
          ? { model, resolution: "" }
          : { model, resolution, ...(userSelectFps && fps ? { fps } : {}), ...(profile.supportsBitrate ? { bitrateLevel } : {}) };
    const ready = Boolean(model && (profile.templateOutput || profile.topaz || resolution) && !sourceError && (!userSelectFps || fps));
    const needsQuote = creditsEnabled || !profile.templateOutput;
    const quoteRequest = ready && needsQuote ? videoEnhanceQuoteRequest(config, params, { resourceId: preparedResourceId, durationMs: source.durationMs }) : undefined;
    const quoteKey = JSON.stringify(quoteRequest || null);
    const quote = quoteResult?.key === quoteKey ? quoteResult.quote : undefined;
    const quoteError = quoteResult?.key === quoteKey ? quoteResult.error : undefined;
    const sourceSpec = quote?.videoEnhancement;
    const canSubmit = ready && (!creditsEnabled || Boolean(quote)) && (profile.templateOutput || Boolean(sourceSpec && preparedSource));

    useEffect(() => {
        if (!quoteRequest) return;
        const controller = new AbortController();
        quoteModel(quoteRequest, controller.signal)
            .then(({ quote: next }) => {
                if (controller.signal.aborted) return;
                if (quoteRequest.sourceVideoResourceId && !next.videoEnhancement) throw new Error("无法获取源视频规格和报价");
                setQuoteResult({ key: quoteKey, quote: next });
            })
            .catch((error) => {
                if (!controller.signal.aborted) setQuoteResult({ key: quoteKey, error: generationErrorMessage(error) });
            });
        return () => controller.abort();
        // quoteKey 是请求的完整序列化，避免对象引用变化重复报价。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [quoteKey]);

    const durationMs = sourceSpec?.sourceDurationMs || node.metadata?.durationMs || 0;
    const durationText = durationMs > 0 ? `${(durationMs / 1000).toFixed(1)} 秒` : "";
    const width = node.metadata?.naturalWidth;
    const height = node.metadata?.naturalHeight;
    const cost = creditsEnabled && quote ? formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true }) : undefined;
    const quoteText = creditsEnabled && quote ? modelQuoteDescription(quote) : undefined;
    const quoteTitle = quote?.billingMode === "per_second" && quoteText ? `${quoteText}。${profile.topaz ? "按源视频时长计费" : `完成后按实际${sourceSpec ? "输出规格和" : "输出"}时长结算，多退少补`}` : quoteText;
    const formatFps = (value: number) => `${value.toFixed(2).replace(/\.?0+$/, "")} fps`;

    const targetShortEdge = profile.templateOutput ? 0 : videoEnhanceResolutionShortEdge(resolution);
    const estimatedSize = estimateTargetDimensions(width, height, targetShortEdge);
    const resolutionLabel = resolution ? formatVideoResolutionLabel(resolution) : "";
    const outputFpsValue = userSelectFps && fps ? formatFps(fps) : sourceSpec ? formatFps(sourceSpec.outputFps) : "";
    const bitrateLabel = bitrateLevelOptions.find((item) => item.value === bitrateLevel)?.label || "中";
    const activeError = sourceError || sourcePrepError || quoteError;
    const probing = ready && !quote && !activeError;

    return (
        <AppModal
            open
            centered
            title="视频画质增强"
            width={520}
            onCancel={onClose}
            okText="开始增强"
            okButtonProps={{
                disabled: !canSubmit,
                title: quoteTitle,
                "aria-label": cost === undefined ? undefined : `开始增强（${cost} 积分）`,
            }}
            onOk={() => canSubmit && onConfirm(params, sourceSpec && preparedSource ? { ...preparedSource, durationMs: sourceSpec.sourceDurationMs } : undefined)}
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-between gap-3">
                    <span className="text-left text-[var(--fs-caption)] text-muted-foreground">{probing && !creditsEnabled ? "正在读取源视频规格…" : ""}</span>
                    <div className="flex shrink-0 items-center gap-2">
                        {cost !== undefined && !profile.topaz ? <span className="text-[var(--fs-caption)] text-muted-foreground">预估</span> : null}
                        <SubmitCostBadge cost={cost} costPending={creditsEnabled && probing} title={quoteTitle} />
                        <CancelBtn />
                        <OkBtn />
                    </div>
                </div>
            )}
        >
            <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                <div className="min-w-0">
                    <div className="text-[var(--fs-label)] text-muted-foreground">源视频</div>
                    <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{width && height ? `${width} × ${height}` : "尺寸未知"}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[var(--fs-label)] text-muted-foreground tabular-nums">
                        <span>{durationText || "时长待识别"}</span>
                        {sourceSpec && sourceSpec.sourceFps > 0 ? (
                            <>
                                <span aria-hidden className="opacity-45">
                                    ·
                                </span>
                                <span>{formatFps(sourceSpec.sourceFps)}</span>
                            </>
                        ) : null}
                    </div>
                </div>

                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                    <ArrowRight className="size-3.5" />
                </span>

                <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[var(--fs-label)]">
                        <span className="text-muted-foreground">增强输出</span>
                        <span className="shrink-0 text-muted-foreground/75 tabular-nums">上限 {profile.maxSourceSeconds}s</span>
                    </div>
                    {sourceError ? (
                        <div className="mt-0.5 text-[var(--fs-body)] font-semibold">暂不可增强</div>
                    ) : profile.templateOutput ? (
                        <div className="mt-0.5 truncate text-[var(--fs-body)] font-semibold">腾讯云模板规格</div>
                    ) : profile.topaz ? (
                        <div className="mt-0.5 truncate text-[var(--fs-body)] font-semibold">{scale === undefined ? "Topaz 默认规格" : `${scale}×`}</div>
                    ) : (
                        <div className="mt-0.5 flex items-baseline gap-1.5 truncate font-mono tabular-nums">
                            <span className="text-[var(--fs-body)] font-semibold">{resolutionLabel || "—"}</span>
                            {estimatedSize ? (
                                <span className="truncate text-[var(--fs-label)] text-muted-foreground">
                                    ≈ {estimatedSize.width} × {estimatedSize.height}
                                </span>
                            ) : null}
                        </div>
                    )}
                    {!sourceError && !profile.topaz ? (
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[var(--fs-label)] text-muted-foreground tabular-nums">
                            <span>{profile.templateOutput ? "按模板输出帧率" : outputFpsValue || "保持原帧率"}</span>
                            {profile.supportsBitrate ? (
                                <>
                                    <span aria-hidden className="opacity-45">
                                        ·
                                    </span>
                                    <span>{bitrateLabel}码率</span>
                                </>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </div>

            {!models.length ? (
                <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2.5 text-[var(--fs-ui)] text-destructive">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>管理员尚未配置可用的画质增强模型。</span>
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    <OptionRow label="增强模型">
                        <Select<string> ariaLabel="增强模型" appearance="field" className="w-full" value={model} onChange={selectModel} options={models.map((value) => ({ value, label: videoProcessingModelLabel(config, value) }))} />
                    </OptionRow>
                    {sourceError ? (
                        <Callout tone="warning" role="alert" className="whitespace-pre-line">
                            {sourceError}
                        </Callout>
                    ) : null}
                    {profile.topaz ? (
                        <>
                            <TopazSlider label="放大倍数" min={1} max={4} initial={2} suffix="×" value={scale} onChange={setScale} />
                            <TopazSlider label="增强强度" min={0.5} max={1.5} initial={1} value={enhancementStrength} onChange={setEnhancementStrength} />
                        </>
                    ) : profile.templateOutput ? (
                        <OptionRow label="输出规格">
                            <div className="flex h-8 items-center rounded-[var(--r-md)] bg-foreground/4 px-3 text-[var(--fs-ui)] text-muted-foreground inset-ring inset-ring-foreground/8">由腾讯云增强模板决定</div>
                        </OptionRow>
                    ) : (
                        <>
                            <OptionRow label="目标分辨率">
                                <SegmentedControl ariaLabel="目标分辨率" block value={resolution} onChange={selectResolution} options={[...resolutionOptions].sort((left, right) => compareVideoResolutions(left.value, right.value))} />
                            </OptionRow>
                            <OptionRow label="输出帧率">
                                {userSelectFps ? (
                                    <SegmentedControl ariaLabel="输出帧率" block value={fps ? String(fps) : undefined} onChange={selectFps} options={fpsOptions.map((value) => ({ value: String(value), label: `${value} fps` }))} />
                                ) : (
                                    <div className="flex h-8 items-center justify-between gap-2 rounded-[var(--r-md)] bg-foreground/4 px-3 text-[var(--fs-ui)] inset-ring inset-ring-foreground/8">
                                        <span className="text-muted-foreground">保持原视频帧率</span>
                                        <span className="font-mono text-[var(--fs-caption)] text-foreground/85 tabular-nums">{sourceSpec ? formatFps(sourceSpec.outputFps) : activeError ? "—" : "识别中…"}</span>
                                    </div>
                                )}
                            </OptionRow>
                            {profile.supportsBitrate ? (
                                <OptionRow label="码率档位">
                                    <SegmentedControl ariaLabel="码率档位" block value={bitrateLevel} onChange={setBitrateLevel} options={bitrateLevelOptions} />
                                </OptionRow>
                            ) : null}
                        </>
                    )}
                </div>
            )}

            {!sourceError && activeError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{activeError}</span>
                </div>
            ) : null}
        </AppModal>
    );
}

function TopazSlider({ label, min, max, initial, suffix = "", value, onChange }: { label: string; min: number; max: number; initial: number; suffix?: string; value?: number; onChange: (value?: number) => void }) {
    const valueText = value === undefined ? "模型默认" : `${value.toFixed(1)}${suffix}`;
    const resetLabel = `将${label}恢复为模型默认`;
    return (
        <OptionRow label={label}>
            <div className="flex items-center gap-2">
                <Slider
                    className="min-w-0 flex-1"
                    ariaLabelForHandle={label}
                    ariaValueTextFormatterForHandle={() => valueText}
                    min={min}
                    max={max}
                    step={0.1}
                    value={value ?? initial}
                    tooltip={{ open: false }}
                    onChange={onChange}
                    onChangeComplete={onChange}
                />
                <span className="w-16 text-right text-[var(--fs-ui)] whitespace-nowrap tabular-nums">{valueText}</span>
                <Button type="text" size="small" aria-label={resetLabel} title={resetLabel} disabled={value === undefined} icon={<RotateCcw className="size-3.5" />} onClick={() => onChange(undefined)} />
            </div>
        </OptionRow>
    );
}

function OptionRow({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
            <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">{label}</span>
            <div className="min-w-0">{children}</div>
        </div>
    );
}
