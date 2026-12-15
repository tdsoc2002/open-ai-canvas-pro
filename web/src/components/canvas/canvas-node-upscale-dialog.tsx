import { useCanvasToolPreference } from "./use-canvas-tool-preference";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Select } from "@/components/ui/base/select";
import { AlertCircle, ArrowRight } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { MAX_UPSCALE_LONG_EDGE, resolveUpscaleSize, type ImageUpscaleAlgorithm, type ImageUpscaleParams } from "@/lib/canvas/image-operation-plan";
import { useImageToolSource } from "./use-image-tool-source";

export type CanvasImageUpscaleParams = ImageUpscaleParams;
type UpscaleDialogProps = { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageUpscaleParams) => void };
const pixelTargets = [1024, 2048, MAX_UPSCALE_LONG_EDGE];
const algorithmOptions: Array<{ value: ImageUpscaleAlgorithm; label: string }> = [
    { value: "high", label: "高质量" },
    { value: "bilinear", label: "双线性" },
    { value: "nearest", label: "最近邻" },
];

export function CanvasNodeUpscaleDialog(props: UpscaleDialogProps) {
    return props.open && props.dataUrl ? <ResizeEditor key={props.dataUrl} {...props} /> : null;
}

function ResizeEditor({ dataUrl, onClose, onConfirm }: UpscaleDialogProps) {
    const { size, error } = useImageToolSource(dataUrl);
    const [preferredAlgorithm, setAlgorithm] = useCanvasToolPreference("image-resize-algorithm");
    const algorithm: ImageUpscaleAlgorithm = preferredAlgorithm === "bilinear" || preferredAlgorithm === "nearest" ? preferredAlgorithm : "high";
    const [preferredEdge, setChosen] = useCanvasToolPreference("image-resize-edge", algorithm);
    const edge = size ? Math.max(size.width, size.height) : 0;
    const chosen = pixelTargets.find((pixels) => pixels > edge && String(pixels) === preferredEdge);
    const target = chosen ?? pixelTargets.find((pixels) => pixels > edge) ?? MAX_UPSCALE_LONG_EDGE;
    const output = size ? resolveUpscaleSize(size.width, size.height, target) : null;
    const ready = Boolean(size && target > edge);
    return (
        <AppModal open centered title="调整图片尺寸" width={680} onCancel={onClose} okText="生成放大图" okButtonProps={{ disabled: !ready }} onOk={() => ready && onConfirm({ targetLongEdge: target, algorithm })}>
            <div className="grid gap-4 md:grid-cols-[minmax(0,240px)_minmax(0,1fr)] md:items-start">
                <figure className="m-0 flex flex-col items-center justify-center rounded-[var(--r-lg)] bg-foreground/4 p-3 inset-ring inset-ring-foreground/8">
                    <img alt="待调整尺寸的图片" src={dataUrl} draggable={false} className="max-h-[240px] max-w-full rounded-[var(--r-md)] object-contain" />
                </figure>
                <div className="flex min-w-0 flex-col gap-3">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-3 inset-ring inset-ring-foreground/8">
                        <div className="min-w-0">
                            <div className="text-[var(--fs-label)] text-muted-foreground">原图</div>
                            <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{size ? `${size.width} × ${size.height}` : "读取中…"}</div>
                        </div>
                        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                            <ArrowRight className="size-3.5" />
                        </span>
                        <div className="min-w-0">
                            <div className="text-[var(--fs-label)] text-muted-foreground">预计输出</div>
                            <div className="mt-0.5 truncate font-mono text-[var(--fs-body)] font-semibold tabular-nums">{output ? `${output.width} × ${output.height}` : "—"}</div>
                        </div>
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">目标长边</span>
                        <Select<number>
                            ariaLabel="目标长边"
                            appearance="field"
                            className="w-full"
                            value={target}
                            onChange={(value) => setChosen(String(value))}
                            options={pixelTargets.map((pixels) => ({ value: pixels, label: `${pixels} px`, disabled: pixels <= edge }))}
                        />
                    </div>
                    <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-3">
                        <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">插值方式</span>
                        <SegmentedControl<ImageUpscaleAlgorithm> ariaLabel="插值方式" block value={algorithm} onChange={setAlgorithm} options={algorithmOptions} />
                    </div>
                    {error || (size && !ready) ? (
                        <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            <span>{error || (edge >= MAX_UPSCALE_LONG_EDGE ? "图片已达到 4K，无需放大" : "请选择大于原图的目标尺寸")}</span>
                        </div>
                    ) : null}
                </div>
            </div>
        </AppModal>
    );
}
