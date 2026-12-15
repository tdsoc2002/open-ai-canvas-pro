import { useEffect, useMemo, useState, type ReactNode } from "react";
import { InputNumber } from "antd";
import { AlertCircle, ArrowRight, ChevronDown } from "@/components/ui/icons";
import { SubmitCostBadge } from "@/components/ui/base/buttons/submit-button";

import { AppModal } from "@/components/ui/product/app-modal";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Select } from "@/components/ui/base/select";
import { videoEnhanceProfile, videoEnhanceQuoteRequest, videoEnhanceResolutionShortEdge, videoEnhanceSourceError, type VideoEnhanceBitrateLevel, type VideoEnhanceParams } from "@/lib/canvas/canvas-video-enhance";
import { listVideoProcessingModels } from "@/lib/canvas/canvas-video-processing";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { modelQuoteDescription } from "@/lib/model-pricing";
import { compareVideoResolutions, formatVideoResolutionLabel } from "@/lib/video-generation-options";
import { quoteModel, type LogicalModelQuote } from "@/services/api/logical-models";
import { modelDisplayName, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";
import { useCanvasToolPreference, useVideoProcessingModel } from "./use-canvas-tool-preference";

type Props = {
    node: CanvasNodeData;
    open: boolean;
    config: AiConfig;
    onClose: () => void;
    onConfirm: (params: VideoEnhanceParams) => void;
};

const bitrateLevelOptions: Array<{ label: string; value: VideoEnhanceBitrateLevel }> = [
    { label: "低", value: "low" },
    { label: "中", value: "medium" },
    { label: "高", value: "high" },
];

export function CanvasVideoEnhanceDialog(props: Props) {
    // 切换节点时重置源视频和报价，输出偏好按模型恢复。
    return props.open ? <EnhanceEditor key={props.node.id} {...props} /> : null;
}

function EnhanceEditor({ node, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = useMemo(() => listVideoProcessingModels(config, "enhance"), [config]);
    const [model, setModel] = useVideoProcessingModel("enhance", models);
    const profile = useMemo(() => videoEnhanceProfile(config, model), [config, model]);
    const sourceShortEdge = Math.min(node.metadata?.naturalWidth || 0, node.metadata?.naturalHeight || 0);
    const resolutionOptions = profile.resolutions.map((value) => {
        const edge = videoEnhanceResolutionShortEdge(value);
        // 低于源视频短边的档位不会提升画质，直接禁用。
        const disabled = sourceShortEdge > 0 && edge > 0 && edge < sourceShortEdge;
        return { value, label: formatVideoResolutionLabel(value), disabled, title: disabled ? "低于源视频分辨率" : undefined };
    });
    const defaultResolution = resolutionOptions.find((item) => item.value === profile.defaultResolution && !item.disabled)?.value || resolutionOptions.find((item) => !item.disabled)?.value || "";
    const [preferredResolution, setResolution] = useCanvasToolPreference("video-enhance-resolution", model);
    const resolution = resolutionOptions.find((item) => item.value === preferredResolution && !item.disabled)?.value ?? defaultResolution;
    const userSelectFps = profile.processing.fpsPolicy === "user_select";
    const fpsOptions = profile.processing.fpsOptions || [];
    const [preferredFps, setFps] = useCanvasToolPreference("video-enhance-fps", model);
    const fps = fpsOptions.find((value) => String(value) === preferredFps) ?? fpsOptions[0];
    const [preferredLevel, setBitrateLevel] = useCanvasToolPreference("video-enhance-bitrate", model);
    const bitrateLevel = bitrateLevelOptions.find((item) => item.value === preferredLevel)?.value ?? "medium";
    const [preferredBitrate, setBitrate] = useCanvasToolPreference("video-enhance-kbps", model);
    const kbps = Number(preferredBitrate);
    const bitrate = Number.isInteger(kbps) && kbps >= 10 && kbps <= 150000 ? kbps : null;
    const [advancedOpen, setAdvancedOpen] = useState(false);
    const [quote, setQuote] = useState<LogicalModelQuote | null>(null);

    useEffect(() => {
        if (bitrate) setAdvancedOpen(true);
    }, [model, bitrate]);

    const sourceError = videoEnhanceSourceError(node, profile.maxSourceSeconds);
    const params: VideoEnhanceParams = {
        model,
        resolution,
        ...(userSelectFps && fps ? { fps } : {}),
        ...(bitrate ? { bitrate } : { bitrateLevel }),
    };
    const ready = Boolean(model && resolution && !sourceError && (!userSelectFps || fps));
    const quoteRequest = ready ? videoEnhanceQuoteRequest(config, params, node.metadata?.durationMs) : undefined;
    const quoteKey = JSON.stringify(quoteRequest || null);

    useEffect(() => {
        if (!creditsEnabled || !quoteRequest) {
            setQuote(null);
            return;
        }
        const controller = new AbortController();
        setQuote(null);
        quoteModel(quoteRequest, controller.signal)
            .then(({ quote: next }) => setQuote(next))
            .catch(() => {
                if (!controller.signal.aborted) setQuote(null);
            });
        return () => controller.abort();
        // quoteKey 是请求的完整序列化，避免对象引用变化重复报价。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [creditsEnabled, quoteKey]);

    const seconds = node.metadata?.durationMs ? Math.ceil(node.metadata.durationMs / 1000) : 0;
    const width = node.metadata?.naturalWidth;
    const height = node.metadata?.naturalHeight;
    const cost = creditsEnabled && quote ? formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true }) : undefined;
    const quoteText = creditsEnabled && quote ? modelQuoteDescription(quote) : undefined;

    const quoteTitle = quote?.billingMode === "per_second" && quoteText ? `${quoteText}；按源视频时长预扣，完成后按实际输出时长结算，多退少补` : quoteText;

    return (
        <AppModal
            open
            centered
            title="视频画质增强"
            width={520}
            onCancel={onClose}
            okText="开始增强"
            okButtonProps={{
                disabled: !ready,
                title: quoteTitle,
                "aria-label": cost === undefined ? undefined : `开始增强（${cost} 积分）`,
            }}
            onOk={() => ready && onConfirm(params)}
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-end gap-2">
                    <SubmitCostBadge cost={cost} costPending={cost === undefined && creditsEnabled && ready} title={quoteTitle} />
                    <CancelBtn />
                    <OkBtn />
                </div>
            )}
        >
            <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                <div className="min-w-0">
                    <div className="text-[var(--fs-label)] text-muted-foreground">源视频</div>
                    <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{width && height ? `${width} × ${height}` : "尺寸未知"}</div>
                    {seconds ? <div className="mt-0.5 text-[var(--fs-label)] text-muted-foreground tabular-nums">{seconds} 秒</div> : null}
                </div>
                <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                    <ArrowRight className="size-3.5" />
                </span>
                <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2 text-[var(--fs-label)]">
                        <span className="text-muted-foreground">增强输出</span>
                        <span className="shrink-0 text-muted-foreground/75 tabular-nums">上限 {profile.maxSourceSeconds}s</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{resolution ? formatVideoResolutionLabel(resolution) : "—"}</div>
                </div>
            </div>

            {!models.length ? (
                <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>管理员尚未配置可用的画质增强模型。</span>
                </div>
            ) : (
                <div className="flex flex-col gap-3">
                    {models.length > 1 ? (
                        <OptionRow label="增强模型">
                            <Select<string> ariaLabel="增强模型" appearance="field" className="w-full" value={model} onChange={setModel} options={models.map((value) => ({ value, label: modelDisplayName(config, value) }))} />
                        </OptionRow>
                    ) : null}
                    <OptionRow label="目标分辨率">
                        <SegmentedControl ariaLabel="目标分辨率" block value={resolution} onChange={setResolution} options={resolutionOptions.toSorted((left, right) => compareVideoResolutions(left.value, right.value))} />
                    </OptionRow>
                    <OptionRow label="输出帧率">
                        {userSelectFps ? (
                            <SegmentedControl ariaLabel="输出帧率" block value={fps ? String(fps) : undefined} onChange={setFps} options={fpsOptions.map((value) => ({ value: String(value), label: `${value} fps` }))} />
                        ) : (
                            <div className="flex h-8 items-center rounded-[var(--r-md)] bg-foreground/4 px-3 text-[var(--fs-ui)] text-muted-foreground inset-ring inset-ring-foreground/8">保持原视频帧率</div>
                        )}
                    </OptionRow>
                    <OptionRow label="码率">
                        <SegmentedControl ariaLabel="码率档位" block disabled={Boolean(bitrate)} value={bitrateLevel} onChange={setBitrateLevel} options={bitrateLevelOptions} />
                    </OptionRow>

                    <div>
                        <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((value) => !value)}>
                            <ChevronDown className={`size-3.5 transition-transform motion-reduce:transition-none ${advancedOpen ? "rotate-180" : ""}`} />
                            高级：精确码率
                        </button>
                        {advancedOpen ? (
                            <div className="mt-2 flex items-center gap-3">
                                <InputNumber
                                    aria-label="精确码率（kbps）"
                                    style={{ width: 200 }}
                                    min={10}
                                    max={150000}
                                    step={500}
                                    precision={0}
                                    value={bitrate}
                                    suffix="kbps"
                                    placeholder="留空使用码率档位"
                                    onChange={(value) => setBitrate(typeof value === "number" ? String(value) : "")}
                                />
                                <span className="text-xs text-muted-foreground">填写后优先于码率档位</span>
                            </div>
                        ) : null}
                    </div>
                </div>
            )}

            {sourceError ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{sourceError}</span>
                </div>
            ) : null}
        </AppModal>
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
