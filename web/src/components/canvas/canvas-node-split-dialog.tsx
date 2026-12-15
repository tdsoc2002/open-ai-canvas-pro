import { useState } from "react";
import { InputNumber } from "antd";
import { AlertCircle, ArrowRight } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { MAX_IMAGE_GRID, planImageTiles, type ImageSplitParams } from "@/lib/canvas/image-operation-plan";
import { useImageToolSource } from "./use-image-tool-source";

export type CanvasImageSplitParams = ImageSplitParams;
type SplitDialogProps = { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageSplitParams) => void };

export function CanvasNodeSplitDialog(props: SplitDialogProps) {
    return props.open && props.dataUrl ? <SplitEditor key={props.dataUrl} {...props} /> : null;
}

function SplitEditor({ dataUrl, onClose, onConfirm }: SplitDialogProps) {
    const [grid, setGrid] = useState<ImageSplitParams>({ rows: 2, columns: 2 });
    const { size, error } = useImageToolSource(dataUrl);
    const valid = size !== null && size.width >= grid.columns && size.height >= grid.rows;
    const tiles = valid ? planImageTiles(size, grid) : [];
    const previewSize = tiles[0];
    const updateCount = (axis: keyof ImageSplitParams, value: number | null) => {
        if (value === null || !Number.isFinite(value)) return;
        setGrid((previous) => ({ ...previous, [axis]: Math.min(MAX_IMAGE_GRID, Math.max(1, Math.round(value))) }));
    };
    return (
        <AppModal open title="宫格切分" width={720} centered onCancel={onClose} okText={`生成 ${grid.rows * grid.columns} 个子节点`} onOk={() => valid && onConfirm(grid)} okButtonProps={{ disabled: !valid }}>
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_240px] md:items-start">
                <figure className="m-0 flex min-w-0 flex-col items-center justify-center rounded-[var(--r-lg)] bg-foreground/4 p-3 inset-ring inset-ring-foreground/8">
                    <div className="relative max-w-full overflow-hidden rounded-[var(--r-md)]">
                        <img alt="待切分图片" src={dataUrl} draggable={false} className="block max-h-[300px] max-w-full object-contain" />
                        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                            {Array.from({ length: grid.columns - 1 }, (_, i) => (
                                <line key={`v${i}`} x1={(100 * (i + 1)) / grid.columns} x2={(100 * (i + 1)) / grid.columns} y1={0} y2={100} stroke="white" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                            ))}
                            {Array.from({ length: grid.rows - 1 }, (_, i) => (
                                <line key={`h${i}`} y1={(100 * (i + 1)) / grid.rows} y2={(100 * (i + 1)) / grid.rows} x1={0} x2={100} stroke="white" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                            ))}
                        </svg>
                    </div>
                </figure>
                <div className="flex flex-col gap-3">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-[var(--r-lg)] bg-foreground/4 px-3 py-2.5 inset-ring inset-ring-foreground/8">
                        <div className="min-w-0">
                            <div className="text-[var(--fs-label)] text-muted-foreground">原图</div>
                            <div className="mt-0.5 truncate font-mono text-[var(--fs-caption)] font-semibold tabular-nums">{size ? `${size.width} × ${size.height}` : "读取中…"}</div>
                        </div>
                        <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-surface text-muted-foreground ring-1 ring-foreground/8 dark:bg-foreground/10">
                            <ArrowRight className="size-3" />
                        </span>
                        <div className="min-w-0">
                            <div className="text-[var(--fs-label)] text-muted-foreground">单块约</div>
                            <div className="mt-0.5 truncate font-mono text-[var(--fs-caption)] font-semibold tabular-nums">{previewSize ? `${previewSize.width} × ${previewSize.height}` : "—"}</div>
                        </div>
                    </div>
                    {(["rows", "columns"] as const).map((axis) => (
                        <label key={axis} className="grid grid-cols-[48px_minmax(0,1fr)] items-center gap-3">
                            <span className="text-[var(--fs-ui)] whitespace-nowrap text-muted-foreground">{axis === "rows" ? "行数" : "列数"}</span>
                            <InputNumber className="w-full" aria-label={axis === "rows" ? "切分行数" : "切分列数"} min={1} max={MAX_IMAGE_GRID} precision={0} value={grid[axis]} onChange={(value) => updateCount(axis, value)} />
                        </label>
                    ))}
                    {error || (size && !valid) ? (
                        <div role="alert" className="flex items-start gap-2 rounded-[var(--r-md)] bg-destructive/10 px-3 py-2 text-[var(--fs-caption)] text-destructive">
                            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                            <span>{error || "行列数超过图片像素尺寸，请减少切分数量"}</span>
                        </div>
                    ) : null}
                </div>
            </div>
        </AppModal>
    );
}
