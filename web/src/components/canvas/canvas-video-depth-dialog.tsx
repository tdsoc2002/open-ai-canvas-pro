import { useEffect, useMemo, useState } from "react";
import { SubmitCostBadge } from "@/components/ui/base/buttons/submit-button";

import { AppModal } from "@/components/ui/product/app-modal";
import { Select } from "@/components/ui/base/select";
import { AlertCircle, ArrowRight } from "@/components/ui/icons";
import { listVideoProcessingModels } from "@/lib/canvas/canvas-video-processing";
import { videoDepthQuoteRequest, videoDepthSourceError, type VideoDepthParams } from "@/lib/canvas/canvas-video-depth";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { MEDIAKIT_DEPTH_MAX_SOURCE_SECONDS, modelCapabilityConfigFor } from "@/lib/model-capabilities";
import { modelQuoteDescription } from "@/lib/model-pricing";
import { quoteModel, type LogicalModelQuote } from "@/services/api/logical-models";
import { modelDisplayName, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";
import { useVideoProcessingModel } from "./use-canvas-tool-preference";

type Props = { node: CanvasNodeData; open: boolean; config: AiConfig; onClose: () => void; onConfirm: (params: VideoDepthParams) => void };

export function CanvasVideoDepthDialog(props: Props) {
    return props.open ? <DepthEditor key={props.node.id} {...props} /> : null;
}

function DepthEditor({ node, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = useMemo(() => listVideoProcessingModels(config, "depth"), [config]);
    const [model, setModel] = useVideoProcessingModel("depth", models);
    const [quote, setQuote] = useState<LogicalModelQuote | null>(null);
    const [quoteError, setQuoteError] = useState("");
    const maxSeconds = modelCapabilityConfigFor(config, model).video?.processing?.maxSourceSeconds || MEDIAKIT_DEPTH_MAX_SOURCE_SECONDS;
    const sourceError = videoDepthSourceError(node, maxSeconds);
    const ready = Boolean(models.includes(model) && !sourceError);
    const quoteRequest = useMemo(() => (ready ? videoDepthQuoteRequest(config, { model }, node.metadata?.durationMs) : undefined), [ready, config, model, node.metadata?.durationMs]);

    useEffect(() => {
        setQuote(null);
        setQuoteError("");
        if (!creditsEnabled || !quoteRequest) return;
        const controller = new AbortController();
        quoteModel(quoteRequest, controller.signal)
            .then(({ quote: next }) => {
                if (!controller.signal.aborted) setQuote(next);
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted) setQuoteError(error instanceof Error ? error.message : "无法获取积分报价");
            });
        return () => controller.abort();
    }, [creditsEnabled, quoteRequest]);

    const cost = creditsEnabled && quote ? formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true }) : undefined;
    const quoteTitle = creditsEnabled && quote ? modelQuoteDescription(quote) : undefined;
    const costPending = Boolean(creditsEnabled && !quote && !quoteError && quoteRequest);
    return (
        <AppModal
            open
            centered
            title="相对深度视频"
            width={520}
            onCancel={onClose}
            okText="开始处理"
            okButtonProps={{
                disabled: !ready || (creditsEnabled && (!quote || Boolean(quoteError))),
                title: quoteTitle,
                "aria-label": cost === undefined ? undefined : `开始处理（${cost} 积分）`,
            }}
            onOk={() => ready && onConfirm({ model })}
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-between gap-3">
                    <span className="text-left text-xs text-muted-foreground">{creditsEnabled && !quote && !costPending ? quoteError || "源视频时长未知，无法报价" : ""}</span>
                    <div className="flex shrink-0 items-center gap-2">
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
                    <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{node.metadata?.naturalWidth && node.metadata?.naturalHeight ? `${node.metadata.naturalWidth} × ${node.metadata.naturalHeight}` : "尺寸待识别"}</div>
                    {node.metadata?.durationMs ? <div className="mt-0.5 text-[var(--fs-label)] text-muted-foreground tabular-nums">{(node.metadata.durationMs / 1000).toFixed(1)} 秒</div> : null}
                </div>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                    <ArrowRight className="size-3.5" />
                </span>
                <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[var(--fs-label)]">
                        <span className="text-muted-foreground">输出规格</span>
                        <span className="shrink-0 text-muted-foreground/75 tabular-nums">上限 {maxSeconds} 秒</span>
                    </div>
                    <div className="mt-0.5 truncate text-[var(--fs-body)] font-semibold">源 ≤ 2K · 输出 HEVC</div>
                </div>
            </div>
            {models.length > 1 ? (
                <div className="mb-4 grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                    <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">处理模型</span>
                    <Select<string> ariaLabel="深度处理模型" appearance="field" className="w-full" value={model} onChange={setModel} options={models.map((value) => ({ value, label: modelDisplayName(config, value) }))} />
                </div>
            ) : null}
            {!models.length ? (
                <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>管理员尚未配置可用的相对深度模型。</span>
                </div>
            ) : null}
            {sourceError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{sourceError}</span>
                </div>
            ) : null}
            {quoteError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{quoteError}</span>
                </div>
            ) : null}
            {creditsEnabled ? <p className="mt-3 text-[var(--fs-caption)] text-muted-foreground">按秒计费时按源视频时长预扣，完成后按实际输出时长结算，多退少补。</p> : null}
        </AppModal>
    );
}
