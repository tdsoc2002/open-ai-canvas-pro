import { useEffect, useMemo, useState } from "react";
import { SubmitCostBadge } from "@/components/ui/base/buttons/submit-button";

import { AppModal } from "@/components/ui/product/app-modal";
import { Select } from "@/components/ui/base/select";
import { AlertCircle, ArrowRight } from "@/components/ui/icons";
import {
    fixedVideoProcessingQuoteRequest,
    fixedVideoProcessingSourceError,
    fixedVideoProcessingTitle,
    listVideoProcessingModels,
    videoProcessingModelLabel,
    type FixedVideoProcessingOperation,
    type FixedVideoProcessingParams,
} from "@/lib/canvas/canvas-video-processing";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS, MEDIAKIT_DEPTH_MAX_SOURCE_SECONDS, TENCENT_MPS_ERASE_SUBTITLES_PROTOCOL, modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { modelQuoteDescription } from "@/lib/model-pricing";
import { quoteModel, type LogicalModelQuote } from "@/services/api/logical-models";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData, VideoSubtitleEraseRegion } from "@/types/canvas";
import type { ReferenceVideo } from "@/types/media";
import { CanvasVideoSubtitleRegionPicker } from "./canvas-video-subtitle-region-picker";
import { useCanvasToolPreference } from "./use-canvas-tool-preference";
import { useVideoProcessingSource } from "./use-video-processing-source";

type Props = {
    node: CanvasNodeData;
    operation: FixedVideoProcessingOperation;
    selectRegion?: boolean;
    open: boolean;
    config: AiConfig;
    onClose: () => void;
    onConfirm: (params: FixedVideoProcessingParams, source?: ReferenceVideo) => void;
};

export function CanvasVideoProcessingDialog(props: Props) {
    return props.open ? <ProcessingEditor key={`${props.node.id}:${props.operation}:${Boolean(props.selectRegion)}`} {...props} /> : null;
}

function ProcessingEditor({ node, operation, selectRegion = false, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = useMemo(() => listVideoProcessingModels(config, operation, selectRegion), [config, operation, selectRegion]);
    const [preferredModel, setModel] = useCanvasToolPreference(`video-${operation}${selectRegion ? "-region" : ""}-model`);
    const model = models.find((item) => item === preferredModel) ?? models[0] ?? "";
    const [quote, setQuote] = useState<LogicalModelQuote | null>(null);
    const [quoteError, setQuoteError] = useState("");
    const [region, setRegion] = useState<VideoSubtitleEraseRegion>();
    const [previewDurationMs, setPreviewDurationMs] = useState(0);
    const [previewSize, setPreviewSize] = useState<{ width: number; height: number } | null>(null);
    const depth = operation === "depth";
    const tencentMps = resolveModelRequestConfig(config, model).interfaceType === TENCENT_MPS_ERASE_SUBTITLES_PROTOCOL;
    const title = depth ? fixedVideoProcessingTitle.depth : selectRegion ? "框选去字幕" : "智能去字幕";
    const maxSeconds = modelCapabilityConfigFor(config, model).video?.processing?.maxSourceSeconds || (depth ? MEDIAKIT_DEPTH_MAX_SOURCE_SECONDS : DEFAULT_VIDEO_PROCESSING_MAX_SOURCE_SECONDS);
    const inputError = fixedVideoProcessingSourceError(operation, node, maxSeconds);
    const { source, preparedSource, preparedResourceId, sourcePrepError } = useVideoProcessingSource(node, tencentMps && !inputError);
    const sourceError = inputError || sourcePrepError;
    const ready = Boolean(models.includes(model) && !sourceError);
    const durationMs = node.metadata?.durationMs || previewDurationMs;
    const width = node.metadata?.naturalWidth || previewSize?.width;
    const height = node.metadata?.naturalHeight || previewSize?.height;
    const quoteRequest = useMemo(() => (ready ? fixedVideoProcessingQuoteRequest(operation, config, { model }, durationMs, preparedResourceId) : undefined), [ready, operation, config, model, durationMs, preparedResourceId]);
    const needsQuote = creditsEnabled || tencentMps;
    const submitSource = tencentMps ? preparedSource : source;

    useEffect(() => {
        setQuote(null);
        setQuoteError("");
        if (!needsQuote || !quoteRequest) return;
        const controller = new AbortController();
        quoteModel(quoteRequest, controller.signal)
            .then(({ quote: next }) => {
                if (!controller.signal.aborted) setQuote(next);
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted) setQuoteError(error instanceof Error ? error.message : "无法获取积分报价");
            });
        return () => controller.abort();
    }, [needsQuote, quoteRequest]);

    const cost = creditsEnabled && quote ? formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true }) : undefined;
    const quoteText = creditsEnabled && quote ? modelQuoteDescription(quote) : undefined;
    const quoteTitle = quote?.billingMode === "per_second" && quoteText ? `${quoteText}。${tencentMps ? "按源视频短边和时长计费" : "按源视频时长预扣，完成后按实际输出时长结算，多退少补"}` : quoteText;
    const costPending = Boolean(creditsEnabled && !quote && !quoteError && (quoteRequest || (ready && tencentMps)));
    const canSubmit = ready && (!selectRegion || Boolean(region)) && Boolean(submitSource) && (!needsQuote || Boolean(quote && !quoteError));
    const showModelSelect = models.length > 1 || (models.length === 1 && tencentMps);
    const footerHint = !tencentMps && creditsEnabled && !quote && !costPending && !quoteError ? "源视频时长未知，无法报价" : selectRegion && ready && !region ? "请先在画面上框选字幕区域" : "";

    return (
        <AppModal
            open
            centered
            title={title}
            width={selectRegion ? 680 : 520}
            onCancel={onClose}
            okText="开始处理"
            okButtonProps={{
                disabled: !canSubmit,
                title: quoteTitle,
                "aria-label": cost === undefined ? undefined : `开始处理（${cost} 积分）`,
            }}
            onOk={() =>
                canSubmit &&
                submitSource &&
                onConfirm(
                    { model, ...(selectRegion && region ? { region } : {}) },
                    {
                        ...submitSource,
                        ...(width ? { width } : {}),
                        ...(height ? { height } : {}),
                        ...(durationMs ? { durationMs } : {}),
                    },
                )
            }
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-between gap-3">
                    <span className="text-left text-[var(--fs-caption)] text-muted-foreground">{footerHint}</span>
                    <div className="flex shrink-0 items-center gap-2">
                        {cost !== undefined ? <span className="text-[var(--fs-caption)] text-muted-foreground">预估</span> : null}
                        <SubmitCostBadge cost={cost} costPending={costPending} title={quoteTitle} />
                        <CancelBtn />
                        <OkBtn />
                    </div>
                </div>
            )}
        >
            <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                <div className="min-w-0">
                    <div className="text-[var(--fs-label)] text-muted-foreground">源视频</div>
                    <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{width && height ? `${width} × ${height}` : "尺寸待识别"}</div>
                    {durationMs ? <div className="mt-0.5 text-[var(--fs-label)] text-muted-foreground tabular-nums">{(durationMs / 1000).toFixed(1)} 秒</div> : null}
                </div>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                    <ArrowRight className="size-3.5" />
                </span>
                <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[var(--fs-label)]">
                        <span className="text-muted-foreground">输出规格</span>
                        <span className="shrink-0 text-muted-foreground/75 tabular-nums">上限 {maxSeconds} 秒</span>
                    </div>
                    <div className="mt-0.5 truncate text-[var(--fs-body)] font-semibold">{depth ? "源 ≤ 2K · 输出 HEVC" : tencentMps ? "腾讯云模板规格" : "源 ≤ 2K · 输出最高 1080P"}</div>
                </div>
            </div>

            {showModelSelect ? (
                <div className="mb-4 grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                    <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">{depth ? "处理模型" : "擦除模型"}</span>
                    <Select<string>
                        ariaLabel={depth ? "深度处理模型" : "字幕擦除模型"}
                        appearance="field"
                        className="w-full"
                        value={model}
                        onChange={setModel}
                        options={models.map((value) => ({ value, label: videoProcessingModelLabel(config, value) }))}
                    />
                </div>
            ) : null}

            {!models.length ? (
                <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>管理员尚未配置可用的{depth ? "相对深度" : "字幕擦除"}模型。</span>
                </div>
            ) : null}
            {sourceError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{sourceError}</span>
                </div>
            ) : null}
            {selectRegion && ready ? <CanvasVideoSubtitleRegionPicker node={node} region={region} onRegionChange={setRegion} onDurationChange={setPreviewDurationMs} onResolutionChange={setPreviewSize} /> : null}
            {quoteError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{quoteError}</span>
                </div>
            ) : null}
        </AppModal>
    );
}
