import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "antd";
import { StatusBadge } from "@/components/ui/base/badges";
import { AppModal } from "@/components/ui/product/app-modal";
import { FileImage, FileText, Film, Music2, RotateCw, UploadCloud, X } from "@/components/ui/icons";
import { formatBytes } from "@/lib/image-utils";
import { isAudioFile } from "@/lib/canvas/canvas-project-generation";
import { CANVAS_UPLOAD_ACCEPT, isTextUploadFile } from "@/lib/canvas/canvas-file-upload";
import type { Position } from "@/types/canvas";

export type CanvasUploadQueueItemStatus = "queued" | "uploading" | "done" | "error";

export type CanvasUploadQueueItem = {
    id: string;
    file: File;
    position: Position;
    nodeId: string;
    status: CanvasUploadQueueItemStatus;
    percent?: number;
    localOnly?: boolean;
    syncPending?: boolean;
    error?: string;
};

type CanvasUploadModalProps = {
    open: boolean;
    items: CanvasUploadQueueItem[];
    onClose: () => void;
    onAddFiles: (files: File[]) => void;
    onRemoveItem: (id: string) => void;
    onRetry: (id?: string) => void;
    onClearCompleted: () => void;
};

const SUPPORTED_TYPE_TAGS = [
    { icon: FileImage, label: "图片" },
    { icon: Film, label: "视频" },
    { icon: Music2, label: "音频" },
    { icon: FileText, label: "TXT / Markdown" },
] as const;

export function CanvasUploadModal({ open, items, onClose, onAddFiles, onRemoveItem, onRetry, onClearCompleted }: CanvasUploadModalProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const dragDepthRef = useRef(0);
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
        if (!open) {
            dragDepthRef.current = 0;
            setDragging(false);
        }
    }, [open]);

    const queuedCount = items.filter((item) => item.status === "queued").length;
    const uploadingCount = items.filter((item) => item.status === "uploading").length;
    const doneCount = items.filter((item) => item.status === "done" && !item.syncPending && !item.localOnly).length;
    const localCount = items.filter((item) => item.status === "done" && item.localOnly).length;
    const savingCount = items.filter((item) => item.status === "done" && item.syncPending).length;
    const failedCount = items.filter((item) => item.status === "error").length;
    const activeCount = queuedCount + uploadingCount;
    const hasItems = items.length > 0;

    const openFilePicker = () => {
        fileInputRef.current?.click();
    };

    const handleDragEnter = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        dragDepthRef.current += 1;
        setDragging(true);
    };

    const handleDragOver = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (Array.from(event.dataTransfer.types).includes("Files")) {
            event.dataTransfer.dropEffect = "copy";
        }
    };

    const handleDragLeave = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragging(false);
    };

    const handleDrop = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        dragDepthRef.current = 0;
        setDragging(false);
        const dropped = Array.from(event.dataTransfer.files || []);
        if (dropped.length) onAddFiles(dropped);
    };

    return (
        <AppModal open={open} title={null} footer={null} width="min(560px, calc(100vw - 24px))" destroyOnHidden onCancel={onClose} flush>
            <div className="flex flex-col overflow-hidden" onDragEnter={handleDragEnter} onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
                <header className="flex h-12 shrink-0 items-center border-b border-border px-5 pr-12">
                    <div role="heading" aria-level={2} className="text-[var(--fs-heading)] font-semibold leading-[var(--lh-heading)] text-foreground">
                        上传文件
                    </div>
                </header>

                <input
                    ref={fileInputRef}
                    type="file"
                    hidden
                    multiple
                    accept={CANVAS_UPLOAD_ACCEPT}
                    onChange={(event) => {
                        const selected = Array.from(event.target.files || []);
                        event.currentTarget.value = "";
                        if (selected.length) onAddFiles(selected);
                    }}
                />

                <section className="min-h-0 flex-1 p-4">
                    {!hasItems ? (
                        <button
                            type="button"
                            onClick={openFilePicker}
                            className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-[var(--r-lg)] border border-dashed px-6 py-9 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                                dragging ? "border-ring bg-ring/8" : "border-border bg-foreground/[0.02] hover:border-foreground/25 hover:bg-foreground/[0.04]"
                            }`}
                        >
                            <span className="grid size-11 place-items-center rounded-[var(--r-lg)] border border-border/70 bg-background text-foreground/80 shadow-2xs">
                                <UploadCloud className="size-5" aria-hidden="true" />
                            </span>
                            <span className="mt-3.5 text-[var(--fs-body)] font-medium text-foreground">拖动文件到这里，或点击选择</span>
                            <span className="mt-3 flex flex-wrap items-center justify-center gap-1.5" aria-label="支持的文件类型">
                                {SUPPORTED_TYPE_TAGS.map(({ icon: Icon, label }) => (
                                    <span key={label} className="inline-flex items-center gap-1 rounded-[var(--r-md)] bg-foreground/[0.045] px-2 py-1 text-[var(--fs-label)] text-muted-foreground">
                                        <Icon className="size-3.5 opacity-75" aria-hidden="true" />
                                        {label}
                                    </span>
                                ))}
                            </span>
                        </button>
                    ) : (
                        <>
                            <button
                                type="button"
                                onClick={openFilePicker}
                                className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-[var(--r-lg)] border border-dashed px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${
                                    dragging ? "border-ring bg-ring/8" : "border-border bg-foreground/[0.02] hover:border-foreground/25 hover:bg-foreground/[0.04]"
                                }`}
                            >
                                <span className="flex min-w-0 items-center gap-2.5">
                                    <span className="grid size-7 shrink-0 place-items-center rounded-[var(--r-md)] border border-border/70 bg-background text-foreground/75">
                                        <UploadCloud className="size-4" aria-hidden="true" />
                                    </span>
                                    <span className="truncate text-[var(--fs-ui)] font-medium text-foreground">继续拖入或点击添加文件</span>
                                </span>
                                <span className="shrink-0 whitespace-nowrap rounded-[var(--r-md)] bg-foreground/[0.06] px-2.5 py-1 text-[var(--fs-label)] font-medium text-foreground/80">添加文件</span>
                            </button>

                            <div className="mt-3.5 mb-2 flex items-center justify-between gap-2 px-0.5">
                                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[var(--fs-caption)] text-muted-foreground tabular-nums">
                                    <span className="font-medium text-foreground/85">上传队列</span>
                                    <span>· 共 {items.length} 项</span>
                                    {uploadingCount > 0 ? <span>· 上传中 {uploadingCount}</span> : null}
                                    {queuedCount > 0 ? <span>· 排队 {queuedCount}</span> : null}
                                    {doneCount > 0 ? <span>· 已完成 {doneCount}</span> : null}
                                    {localCount > 0 ? <span>· 仅本机 {localCount}</span> : null}
                                    {savingCount > 0 ? <span>· 待保存 {savingCount}</span> : null}
                                    {failedCount > 0 ? <span className="text-status-error">· 失败 {failedCount}</span> : null}
                                </div>
                                <div className="flex shrink-0 items-center gap-3 text-[var(--fs-label)]">
                                    {failedCount + localCount > 0 ? (
                                        <button type="button" onClick={() => onRetry()} className="cursor-pointer font-medium text-foreground/75 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                                            全部重试
                                        </button>
                                    ) : null}
                                    {doneCount > 0 ? (
                                        <button type="button" onClick={onClearCompleted} className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                                            清空已完成
                                        </button>
                                    ) : null}
                                </div>
                            </div>

                            <div className="thin-scrollbar max-h-64 divide-y divide-border/70 overflow-y-auto rounded-[var(--r-lg)] border border-border bg-foreground/[0.015]" role="list" aria-label="上传队列">
                                {items.map((item, index) => {
                                    const sizeText = formatBytes(item.file.size);
                                    const canRemove = item.status !== "uploading";
                                    const removeTitle = item.status === "queued" ? `取消排队 ${item.file.name}` : `移除 ${item.file.name}`;
                                    return (
                                        <div key={item.id} role="listitem" className="flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-foreground/[0.025]">
                                            <span className="min-w-6 shrink-0 whitespace-nowrap text-center text-[var(--fs-label)] text-muted-foreground tabular-nums" aria-hidden="true">
                                                {index + 1}
                                            </span>
                                            <div className="relative size-10 shrink-0 overflow-hidden rounded-[var(--r-md)] border border-border/60 bg-muted">
                                                <CanvasUploadFilePreview file={item.file} />
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className="truncate text-[var(--fs-ui)] font-medium leading-5 text-foreground" title={item.file.name}>
                                                    {item.file.name}
                                                </div>
                                                <div className="mt-0.5 flex items-center gap-2 text-[var(--fs-label)] leading-4 text-muted-foreground tabular-nums">
                                                    <span className="shrink-0 whitespace-nowrap">
                                                        {uploadFileKindLabel(item.file)}
                                                        {sizeText ? ` · ${sizeText}` : ""}
                                                    </span>
                                                    {item.status === "uploading" ? (
                                                        <span className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
                                                            <span className="block h-full rounded-full bg-status-loading motion-safe:transition-[width] motion-safe:duration-150" style={{ width: `${Math.max(6, item.percent ?? 8)}%` }} />
                                                        </span>
                                                    ) : null}
                                                    {(item.status === "error" || item.localOnly) && item.error ? (
                                                        <span className="min-w-0 truncate text-status-error" title={item.error}>
                                                            · {item.error}
                                                        </span>
                                                    ) : null}
                                                </div>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-1.5">
                                                {item.status === "queued" ? (
                                                    <StatusBadge tone="neutral" size="sm" label="排队中" />
                                                ) : item.status === "uploading" ? (
                                                    <StatusBadge tone="loading" size="sm" label={item.percent === 100 ? "保存到画布" : item.percent !== undefined ? `上传中 ${item.percent}%` : "上传中"} />
                                                ) : item.status === "done" ? (
                                                    <StatusBadge tone={item.localOnly || item.syncPending ? "warning" : "success"} size="sm" label={item.localOnly ? "仅本机" : item.syncPending ? "待保存" : "已添加"} />
                                                ) : (
                                                    <StatusBadge tone="error" size="sm" label="失败" title={item.error} />
                                                )}
                                                {item.status === "error" || (item.status === "done" && item.localOnly) ? (
                                                    <button
                                                        type="button"
                                                        title={`重试 ${item.file.name}`}
                                                        aria-label={`重试 ${item.file.name}`}
                                                        onClick={() => onRetry(item.id)}
                                                        className="grid size-6 cursor-pointer place-items-center rounded-[var(--r-md)] text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                                                    >
                                                        <RotateCw className="size-3.5" aria-hidden="true" />
                                                    </button>
                                                ) : null}
                                                {canRemove ? (
                                                    <button
                                                        type="button"
                                                        title={removeTitle}
                                                        aria-label={removeTitle}
                                                        onClick={() => onRemoveItem(item.id)}
                                                        className="grid size-6 cursor-pointer place-items-center rounded-[var(--r-md)] text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                                                    >
                                                        <X className="size-3.5" aria-hidden="true" />
                                                    </button>
                                                ) : (
                                                    <span className="size-6 shrink-0" aria-hidden="true" />
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </section>

                <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3">
                    {!hasItems ? (
                        <>
                            <Button onClick={onClose}>关闭</Button>
                            <Button type="primary" icon={<UploadCloud className="size-4" />} onClick={openFilePicker}>
                                选择文件
                            </Button>
                        </>
                    ) : activeCount > 0 ? (
                        <>
                            <Button onClick={openFilePicker}>继续添加</Button>
                            <Button type="primary" onClick={onClose}>
                                后台继续
                            </Button>
                        </>
                    ) : failedCount + localCount > 0 ? (
                        <>
                            <Button onClick={onClose}>关闭</Button>
                            <Button type="primary" icon={<RotateCw className="size-3.5" />} onClick={() => onRetry()}>
                                重试上传（{failedCount + localCount}）
                            </Button>
                        </>
                    ) : (
                        <>
                            <Button onClick={openFilePicker}>继续添加</Button>
                            <Button type="primary" onClick={onClose}>
                                完成
                            </Button>
                        </>
                    )}
                </footer>
            </div>
        </AppModal>
    );
}

function CanvasUploadFilePreview({ file }: { file: File }) {
    const [previewUrl, setPreviewUrl] = useState("");

    useEffect(() => {
        if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) return;
        const objectUrl = URL.createObjectURL(file);
        setPreviewUrl(objectUrl);
        return () => URL.revokeObjectURL(objectUrl);
    }, [file]);

    if (file.type.startsWith("image/") && previewUrl) {
        return <img src={previewUrl} alt={`预览：${file.name}`} className="size-full object-cover" decoding="async" />;
    }
    if (file.type.startsWith("video/") && previewUrl) {
        return <video src={previewUrl} aria-label={`预览：${file.name}`} muted playsInline preload="metadata" className="size-full object-cover" />;
    }
    return (
        <div className="grid size-full place-items-center text-muted-foreground">
            {isTextUploadFile(file) ? <FileText className="size-4" aria-hidden="true" /> : file.type.startsWith("audio/") || isAudioFile(file) ? <Music2 className="size-4" aria-hidden="true" /> : <FileImage className="size-4" aria-hidden="true" />}
        </div>
    );
}

function uploadFileKindLabel(file: File) {
    if (file.type.startsWith("image/")) return "图片";
    if (file.type.startsWith("video/")) return "视频";
    if (file.type.startsWith("audio/") || isAudioFile(file)) return "音频";
    if (isTextUploadFile(file)) return "文本";
    return "文件";
}
