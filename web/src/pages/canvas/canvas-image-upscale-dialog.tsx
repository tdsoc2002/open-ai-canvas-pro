import { useCanvasToolPreference } from "@/components/canvas/use-canvas-tool-preference";
import { useQuery } from "@tanstack/react-query";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Select } from "@/components/ui/base/select";
import { AlertCircle, ArrowRight, FlameFilled } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { nodeReferenceImage } from "@/lib/canvas/canvas-project-generation";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { isMediaKitImageUpscaleProtocol } from "@/lib/model-capabilities";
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
        if (cost?.available === false || image?.processing !== "image_upscale" || !isMediaKitImageUpscaleProtocol(cost?.protocol)) return [];
        const multiples = (image.parameters?.find((param) => param.name === "multiple" && param.enabled !== false)?.values ?? []).filter((value): value is number => typeof value === "number");
        const label = cost?.channelLabel?.trim() || modelDisplayName(config, model);
        return multiples.length ? [{ model, multiples, label, channelId: channel.id }] : [];
    });
}

export function CanvasImageUpscaleDialog({ node, config, onClose, onConfirm }: Props) {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const models = listCanvasImageUpscaleModels(config);
    const [selectedModel, setModel] = useCanvasToolPreference("image-upscale-model");
    const selected = models.find((item) => item.model === selectedModel) ?? models[0];
    const model = selected?.model ?? "";
    const [selectedMultiple, setSelectedMultiple] = useCanvasToolPreference("image-upscale-value", model);
    const multiple = selected?.multiples.find((value) => String(value) === selectedMultiple) ?? selected?.multiples[0];
    const source = nodeReferenceImage(node);
    const resourceId = resourceIdFromStorageKey(source?.storageKey) || resourceIdFromFileUrl(source?.url || source?.dataUrl);
    const prepareSource = useQuery({
        queryKey: ["canvas-image-upscale-source", node.id, node.updatedAt, source?.storageKey],
        enabled: Boolean(selected && source && !resourceId),
        retry: false,
        queryFn: async () => {
            if (!source) throw new Error("请先上传源图片");
            const prepared = await prepareBackendImageReference(source);
            if (!resourceIdFromStorageKey(prepared.storageKey)) throw new Error("请先保存原图到资源存储");
            return prepared;
        },
    });
    const preparedSource = resourceId && source ? { ...source, storageKey: resourceStorageKey(resourceId) } : prepareSource.data;
    const quoteResourceId = resourceIdFromStorageKey(preparedSource?.storageKey);
    const ready = Boolean(selected && multiple !== undefined && source && quoteResourceId);
    const quote = useQuery({
        queryKey: ["canvas-image-upscale-quote", selected?.channelId, model, multiple, quoteResourceId],
        enabled: ready,
        retry: false,
        queryFn: ({ signal }) =>
            quoteModel({ channelId: selected?.channelId, modelKey: modelOptionName(model), sourceImageResourceId: quoteResourceId, intent: { capability: "image", operation: "image_upscale", inputs: { image: 1 }, options: { multiple } } }, signal),
    });
    const issue = !source ? "请先上传源图片" : !models.length ? "管理员尚未启用图片超分模型" : prepareSource.error?.message || quote.error?.message;
    const dimensions = quote.data?.quote.imageUpscale;
    const cost = creditsEnabled && quote.data ? formatMicrocreditQuote(quote.data.quote.amountMicrocredits, { fixed: true }) : undefined;
    const readingDimensions = Boolean(selected && source && !dimensions && !issue);
    const sourceSize = dimensions ? `${dimensions.sourceWidth} × ${dimensions.sourceHeight}` : undefined;
    const outputSize = dimensions ? `${dimensions.outputWidth} × ${dimensions.outputHeight}` : undefined;
    const costPending = creditsEnabled && (readingDimensions || (ready && quote.isPending));
    const canSubmit = ready && Boolean(dimensions) && !quote.isError;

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
                if (canSubmit && multiple !== undefined) onConfirm({ sourceNodeId: node.id, model, multiple }, preparedSource);
            }}
            footer={(_, { OkBtn, CancelBtn }) => (
                <div className="flex items-center justify-end gap-2">
                    {cost !== undefined && quote.data?.quote.estimated ? <span className="text-[var(--fs-caption)] text-muted-foreground">预估</span> : null}
                    {costPending ? (
                        <span className="text-[var(--fs-caption)] text-muted-foreground">正在计算积分…</span>
                    ) : cost !== undefined ? (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                            <FlameFilled data-slot="submit-cost-icon" aria-hidden />
                            {cost}
                        </span>
                    ) : null}
                    <CancelBtn />
                    <OkBtn />
                </div>
            )}
        >
            {selected ? (
                <div className="mb-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                    <div className="min-w-0">
                        <div className="text-[var(--fs-label)] text-muted-foreground">原图</div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{sourceSize ?? (readingDimensions ? <span className="font-sans">读取尺寸中…</span> : "—")}</div>
                    </div>
                    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                        <ArrowRight className="size-3.5" />
                    </span>
                    <div className="min-w-0">
                        <div className="text-[var(--fs-label)] text-muted-foreground">预计输出</div>
                        <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{outputSize ?? "—"}</div>
                    </div>
                </div>
            ) : null}

            {selected ? (
                <div className="flex flex-col gap-3">
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">增强模型</span>
                        <Select<string> ariaLabel="增强模型" appearance="field" className="w-full" value={model} onChange={setModel} options={models.map((item) => ({ value: item.model, label: item.label }))} />
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">放大倍数</span>
                        <SegmentedControl
                            ariaLabel="放大倍数"
                            block
                            value={multiple === undefined ? undefined : String(multiple)}
                            onChange={setSelectedMultiple}
                            options={selected.multiples.map((value) => ({ value: String(value), label: `${value}×` }))}
                        />
                    </div>
                </div>
            ) : null}

            {issue ? (
                <div role="alert" className="mt-3 flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>{issue}</span>
                </div>
            ) : null}
        </AppModal>
    );
}
