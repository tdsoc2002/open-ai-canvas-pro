import { useQuery } from "@tanstack/react-query";
import { useCanvasToolPreference } from "@/components/canvas/use-canvas-tool-preference";
import { SubmitCostBadge } from "@/components/ui/base/buttons/submit-button";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Select } from "@/components/ui/base/select";
import { AlertCircle, ArrowRight } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { nodeReferenceImage } from "@/lib/canvas/canvas-project-generation";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { imageUpscaleNeedsSourceDimensions, isMediaKitImageUpscaleProtocol, JIMENG_IMAGE_UPSCALE_PROTOCOL, TENCENT_MPS_IMAGE_UPSCALE_PROTOCOL } from "@/lib/model-capabilities";
import { prepareBackendImageReference } from "@/services/api/generation-task";
import { quoteModel } from "@/services/api/logical-models";
import { resourceIdFromFileUrl, resourceIdFromStorageKey, resourceStorageKey } from "@/services/api/resources";
import { modelDisplayName, modelOptionsFromChannels, modelOptionName, resolveModelChannel, type AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import type { ReferenceImage } from "@/types/image";

type Props = {
    node: CanvasNodeData;
    config: AiConfig;
    onClose: () => void;
    onConfirm: (params: NonNullable<CanvasNodeMetadata["imageUpscale"]>, source?: ReferenceImage) => void;
};

export function listCanvasImageUpscaleModels(config: AiConfig) {
    return modelOptionsFromChannels(config.channels).flatMap((model) => {
        const channel = resolveModelChannel(config, model);
        if (channel.scope !== "system" || channel.enabled === false) return [];
        const cost = channel.modelCosts?.find((item) => item.model === modelOptionName(model));
        const image = cost?.capabilityConfig?.image;
        if (cost?.available === false || image?.processing !== "image_upscale") return [];
        const protocol = cost?.protocol;
        const byResolution = protocol === JIMENG_IMAGE_UPSCALE_PROTOCOL;
        const parameter = image.parameters?.find((param) => param.name === (byResolution ? "targetResolution" : "multiple") && param.enabled !== false);
        const values = (parameter?.values ?? []).filter((value): value is number | string => (byResolution ? typeof value === "string" : typeof value === "number"));
        const mediaKit = isMediaKitImageUpscaleProtocol(protocol);
        let label = (mediaKit ? cost?.channelLabel?.trim() : undefined) || modelDisplayName(config, model);
        if (protocol === TENCENT_MPS_IMAGE_UPSCALE_PROTOCOL && !label.includes("腾讯")) label += "（腾讯云 MPS）";
        if (mediaKit && !label.includes("火山")) label += "（火山 MediaKit）";
        return values.length ? [{ model, values, byResolution, label, needsSourceDimensions: imageUpscaleNeedsSourceDimensions(protocol), channelId: channel.id }] : [];
    });
}

export function CanvasImageUpscaleDialog({ node, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = listCanvasImageUpscaleModels(config);
    const [selectedModel, selectModel] = useCanvasToolPreference("image-upscale-model");
    const selected = models.find((item) => item.model === selectedModel) ?? models[0];
    const needsSourceDimensions = selected?.needsSourceDimensions ?? false;
    const model = selected?.model ?? "";
    const [selectedValue, selectValue] = useCanvasToolPreference("image-upscale-value", model);
    const value = selected?.values.find((item) => String(item) === selectedValue) ?? selected?.values[0];
    const options = typeof value === "string" ? { targetResolution: value } : { multiple: value };
    const optionLabel = selected?.byResolution ? "目标分辨率" : "放大倍数";
    const source = nodeReferenceImage(node);
    const resourceId = resourceIdFromStorageKey(source?.storageKey) || resourceIdFromFileUrl(source?.url || source?.dataUrl);
    const prepareSource = useQuery({
        queryKey: ["canvas-image-upscale-source", node.id, node.updatedAt, source?.storageKey],
        enabled: Boolean(needsSourceDimensions && source && !resourceId),
        retry: false,
        queryFn: async () => {
            if (!source) throw new Error("请先上传源图片");
            const prepared = await prepareBackendImageReference(source);
            if (!resourceIdFromStorageKey(prepared.storageKey)) throw new Error("请先保存原图到资源存储");
            return prepared;
        },
    });
    const preparedSource = resourceId && source ? { ...source, storageKey: resourceStorageKey(resourceId) } : prepareSource.data;
    const quoteResourceId = needsSourceDimensions ? resourceIdFromStorageKey(preparedSource?.storageKey) : undefined;
    const ready = Boolean(selected && value !== undefined && source && (!needsSourceDimensions || quoteResourceId));
    const quote = useQuery({
        queryKey: ["canvas-image-upscale-quote", selected?.channelId, model, value, quoteResourceId],
        enabled: ready && (creditsEnabled || needsSourceDimensions),
        retry: false,
        queryFn: ({ signal }) => quoteModel({ channelId: selected?.channelId, modelKey: modelOptionName(model), sourceImageResourceId: quoteResourceId, intent: { capability: "image", operation: "image_upscale", inputs: { image: 1 }, options } }, signal),
    });
    const issue = !source ? "请先上传源图片" : !models.length ? "管理员尚未启用图片超分模型" : (needsSourceDimensions ? prepareSource.error?.message : undefined) || quote.error?.message;
    const dimensions = quote.data?.quote.imageUpscale;
    const cost = creditsEnabled && quote.data ? formatMicrocreditQuote(quote.data.quote.amountMicrocredits, { fixed: true }) : undefined;
    const hold = creditsEnabled && dimensions && dimensions.reservedAmountMicrocredits > (quote.data?.quote.amountMicrocredits ?? 0) ? formatMicrocreditQuote(dimensions.reservedAmountMicrocredits, { fixed: true }) : undefined;
    const readingDimensions = Boolean(needsSourceDimensions && source && !dimensions && !issue);
    const sourceSize = dimensions ? `${dimensions.sourceWidth} × ${dimensions.sourceHeight}` : undefined;
    const outputSize = typeof value === "string" ? value.toUpperCase() : dimensions?.outputWidth && dimensions.outputHeight ? `${dimensions.outputWidth} × ${dimensions.outputHeight}` : undefined;
    const costPending = creditsEnabled && (readingDimensions || (ready && quote.isPending));
    const canSubmit = ready && (!creditsEnabled || Boolean(quote.data)) && (!needsSourceDimensions || Boolean(dimensions)) && !quote.isError;

    return (
        <AppModal
            open
            centered
            title="图片画质增强"
            width={520}
            onCancel={onClose}
            okText="开始增强"
            okButtonProps={{ disabled: !canSubmit, "aria-label": cost === undefined ? undefined : `开始增强（${cost} 积分）` }}
            onOk={() => {
                if (canSubmit && value !== undefined) {
                    onConfirm({ sourceNodeId: node.id, model, ...(typeof value === "string" ? { targetResolution: value } : { multiple: value }) }, needsSourceDimensions ? preparedSource : undefined);
                }
            }}
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-end gap-2">
                    {cost !== undefined && quote.data?.quote.estimated ? <span className="text-[var(--fs-caption)] text-muted-foreground">预估</span> : null}
                    <SubmitCostBadge cost={cost} costPending={costPending} />
                    <CancelBtn />
                    <OkBtn />
                </div>
            )}
        >
            {needsSourceDimensions ? (
                <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                    <div className="min-w-0">
                        <div className="text-[var(--fs-label)] text-muted-foreground">原图</div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{sourceSize ?? (readingDimensions ? <span className="font-sans">读取尺寸中…</span> : "—")}</div>
                    </div>
                    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                        <ArrowRight className="size-3.5" />
                    </span>
                    <div className="min-w-0">
                        <div className="text-[var(--fs-label)] text-muted-foreground">{selected?.byResolution ? "目标档位" : "预计输出"}</div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{outputSize ?? "—"}</div>
                    </div>
                </div>
            ) : null}

            {selected ? (
                <div className="flex flex-col gap-3">
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">增强模型</span>
                        <Select<string> ariaLabel="增强模型" appearance="field" className="w-full" value={model} onChange={selectModel} options={models.map((item) => ({ value: item.model, label: item.label }))} />
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">{optionLabel}</span>
                        <SegmentedControl
                            ariaLabel={optionLabel}
                            block
                            value={value === undefined ? undefined : String(value)}
                            onChange={selectValue}
                            options={selected.values.map((value) => ({ value: String(value), label: typeof value === "string" ? value.toUpperCase() : `${value}×` }))}
                        />
                    </div>
                </div>
            ) : null}

            {hold ? <p className="mt-3 text-[var(--fs-caption)] text-muted-foreground">提交时预留 {hold} 积分，完成后按实际输出尺寸扣费。</p> : null}
            {issue ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{issue}</span>
                </div>
            ) : null}
        </AppModal>
    );
}
