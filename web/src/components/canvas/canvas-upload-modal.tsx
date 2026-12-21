import { useTranslation } from "react-i18next";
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
    { icon: FileImage, label: "image" },
    { icon: Film, label: "video" },
    { icon: Music2, label: "audio" },
    { icon: FileText, label: "text" },
] as const;

export function CanvasUploadModal({ open, items, onClose, onAddFiles, onRemoveItem, onRetry, onClearCompleted }: CanvasUploadModalProps) {
    const { t } = useTranslation();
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
                        {t("canvasPage.upload.uploadFile")}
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
                            <span className="mt-3.5 text-[var(--fs-body)] font-medium text-foreground">{t("canvasPage.upload.dropHere")}</span>
                            <span className="mt-3 flex flex-wrap items-center justify-center gap-1.5" aria-label={t("canvasPage.upload.supportedTypes")}>
                                {SUPPORTED_TYPE_TAGS.map(({ icon: Icon, label }) => (
                                    <span key={label} className="inline-flex items-center gap-1 rounded-[var(--r-md)] bg-foreground/[0.045] px-2 py-1 text-[var(--fs-label)] text-muted-foreground">
                                        <Icon className="size-3.5 opacity-75" aria-hidden="true" />
                                        {label === "text" ? "TXT / Markdown" : t(`canvasA.media.${label}`)}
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
                                    <span className="truncate text-[var(--fs-ui)] font-medium text-foreground">{t("canvasPage.upload.dropMore")}</span>
                                </span>
                                <span className="shrink-0 whitespace-nowrap rounded-[var(--r-md)] bg-foreground/[0.06] px-2.5 py-1 text-[var(--fs-label)] font-medium text-foreground/80">{t("canvasPage.upload.addFiles")}</span>
                            </button>

                            <div className="mt-3.5 mb-2 flex flex-wrap items-center justify-between gap-2 px-0.5">
                                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[var(--fs-caption)] text-muted-foreground tabular-nums">
                                    <span className="font-medium text-foreground/85">{t("canvasPage.upload.queue")}</span>
                                    <span>· {t("canvasPage.upload.total", { count: items.length })}</span>
                                    {uploadingCount > 0 ? (
                                        <span>
                                            · {t("canvasPage.upload.uploading")} {uploadingCount}
                                        </span>
                                    ) : null}
                                    {queuedCount > 0 ? (
                                        <span>
                                            · {t("canvasPage.upload.queued")} {queuedCount}
                                        </span>
                                    ) : null}
                                    {doneCount > 0 ? (
                                        <span>
                                            · {t("canvasPage.upload.completed")} {doneCount}
                                        </span>
                                    ) : null}
                                    {localCount > 0 ? (
                                        <span>
                                            · {t("canvasPage.upload.localOnly")} {localCount}
                                        </span>
                                    ) : null}
                                    {savingCount > 0 ? (
                                        <span>
                                            · {t("canvasPage.upload.saving")} {savingCount}
                                        </span>
                                    ) : null}
                                    {failedCount > 0 ? (
                                        <span className="text-status-error">
                                            · {t("canvasPage.upload.failed")} {failedCount}
                                        </span>
                                    ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-3 text-[var(--fs-label)]">
                                    {failedCount + localCount > 0 ? (
                                        <button type="button" onClick={() => onRetry()} className="cursor-pointer font-medium text-foreground/75 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                                            {t("canvasPage.upload.retryAll")}
                                        </button>
                                    ) : null}
                                    {doneCount > 0 ? (
                                        <button type="button" onClick={onClearCompleted} className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                                            {t("canvasPage.upload.clearCompleted")}
                                        </button>
                                    ) : null}
                                </div>
                            </div>

                            <div className="thin-scrollbar max-h-64 divide-y divide-border/70 overflow-y-auto rounded-[var(--r-lg)] border border-border bg-foreground/[0.015]" role="list" aria-label={t("canvasPage.upload.queue")}>
                                {items.map((item, index) => {
                                    const sizeText = formatBytes(item.file.size);
                                    const canRemove = item.status !== "uploading";
                                    const removeTitle = t(item.status === "queued" ? "canvasPage.upload.cancelQueued" : "canvasPage.upload.removeFile", { name: item.file.name });
                                    const retryTitle = t("canvasPage.upload.retryFile", { name: item.file.name });
                                    return (
                                        <div key={item.id} role="listitem" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-2.5 transition-colors hover:bg-foreground/[0.025] sm:gap-x-3">
                                            <span className="min-w-6 shrink-0 whitespace-nowrap text-center text-[var(--fs-label)] text-muted-foreground tabular-nums" aria-hidden="true">
                                                {index + 1}
                                            </span>
                                            <div className="relative size-10 shrink-0 overflow-hidden rounded-[var(--r-md)] border border-border/60 bg-muted">
                                                <CanvasUploadFilePreview file={item.file} />
                                            </div>
                                            <div className="min-w-0 flex-[1_1_8rem]">
                                                <div className="text-[var(--fs-ui)] font-medium leading-5 text-foreground [overflow-wrap:anywhere] sm:truncate" title={item.file.name}>
                                                    {item.file.name}
                                                </div>
                                                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[var(--fs-label)] leading-4 text-muted-foreground tabular-nums">
                                                    <span className="shrink-0 whitespace-nowrap">
                                                        {t(uploadFileKindKey(item.file))}
                                                        {sizeText ? ` · ${sizeText}` : ""}
                                                    </span>
                                                    {item.status === "uploading" ? (
                                                        <span className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
                                                            <span className="block h-full rounded-full bg-status-loading motion-safe:transition-[width] motion-safe:duration-150" style={{ width: `${Math.max(6, item.percent ?? 8)}%` }} />
                                                        </span>
                                                    ) : null}
                                                </div>
                                            </div>
                                            <div className="ml-auto flex shrink-0 items-center gap-1.5">
                                                {item.status === "queued" ? (
                                                    <StatusBadge tone="neutral" size="sm" label={t("canvasPage.taskStatus.queued")} />
                                                ) : item.status === "uploading" ? (
                                                    <StatusBadge
                                                        tone="loading"
                                                        size="sm"
                                                        label={item.percent === 100 ? t("canvasPage.upload.savingToCanvas") : item.percent !== undefined ? `${t("canvasPage.upload.uploading")} ${item.percent}%` : t("canvasPage.upload.uploading")}
                                                    />
                                                ) : item.status === "done" ? (
                                                    <StatusBadge
                                                        tone={item.localOnly || item.syncPending ? "warning" : "success"}
                                                        size="sm"
                                                        label={item.localOnly ? t("canvasPage.upload.localOnly") : item.syncPending ? t("canvasPage.upload.saving") : t("canvasPage.upload.fileAdded")}
                                                    />
                                                ) : (
                                                    <StatusBadge tone="error" size="sm" label={t("canvasPage.upload.failed")} title={item.error} />
                                                )}
                                                {item.status === "error" || (item.status === "done" && item.localOnly) ? (
                                                    <button
                                                        type="button"
                                                        title={retryTitle}
                                                        aria-label={retryTitle}
                                                        onClick={() => onRetry(item.id)}
                                                        className="grid size-10 cursor-pointer sm:size-6 place-items-center rounded-[var(--r-md)] text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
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
                                                        className="grid size-10 cursor-pointer sm:size-6 place-items-center rounded-[var(--r-md)] text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                                                    >
                                                        <X className="size-3.5" aria-hidden="true" />
                                                    </button>
                                                ) : (
                                                    <span className="size-10 shrink-0 sm:size-6" aria-hidden="true" />
                                                )}
                                            </div>
                                            {(item.status === "error" || item.localOnly) && item.error ? <p className="m-0 min-w-0 basis-full text-[var(--fs-label)] leading-5 text-status-error [overflow-wrap:anywhere] sm:pl-9">{item.error}</p> : null}
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </section>

                <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
                    {!hasItems ? (
                        <>
                            <Button onClick={onClose}>{t("common.close")}</Button>
                            <Button type="primary" icon={<UploadCloud className="size-4" />} onClick={openFilePicker}>
                                {t("canvasPage.upload.chooseFiles")}
                            </Button>
                        </>
                    ) : activeCount > 0 ? (
                        <>
                            <Button onClick={openFilePicker}>{t("canvasPage.upload.addMore")}</Button>
                            <Button type="primary" onClick={onClose}>
                                {t("canvasPage.upload.background")}
                            </Button>
                        </>
                    ) : failedCount + localCount > 0 ? (
                        <>
                            <Button onClick={onClose}>{t("common.close")}</Button>
                            <Button type="primary" icon={<RotateCw className="size-3.5" />} onClick={() => onRetry()}>
                                {t("canvasPage.upload.retryCount", { count: failedCount + localCount })}
                            </Button>
                        </>
                    ) : (
                        <>
                            <Button onClick={openFilePicker}>{t("canvasPage.upload.addMore")}</Button>
                            <Button type="primary" onClick={onClose}>
                                {t("canvasPage.upload.finish")}
                            </Button>
                        </>
                    )}
                </footer>
            </div>
        </AppModal>
    );
}

function CanvasUploadFilePreview({ file }: { file: File }) {
    const { t } = useTranslation();
    const [previewUrl, setPreviewUrl] = useState("");

    useEffect(() => {
        if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) return;
        const objectUrl = URL.createObjectURL(file);
        setPreviewUrl(objectUrl);
        return () => URL.revokeObjectURL(objectUrl);
    }, [file]);

    if (file.type.startsWith("image/") && previewUrl) {
        return <img src={previewUrl} alt={t("canvasPage.upload.previewFile", { name: file.name })} className="size-full object-cover" decoding="async" onError={() => setPreviewUrl("")} />;
    }
    if (file.type.startsWith("video/") && previewUrl) {
        return <video src={previewUrl} aria-label={t("canvasPage.upload.previewFile", { name: file.name })} muted playsInline preload="metadata" className="size-full object-cover" onError={() => setPreviewUrl("")} />;
    }
    return (
        <div className="grid size-full place-items-center text-muted-foreground">
            {isTextUploadFile(file) ? <FileText className="size-4" aria-hidden="true" /> : file.type.startsWith("audio/") || isAudioFile(file) ? <Music2 className="size-4" aria-hidden="true" /> : <FileImage className="size-4" aria-hidden="true" />}
        </div>
    );
}

function uploadFileKindKey(file: File) {
    if (file.type.startsWith("image/")) return "canvasA.media.image";
    if (file.type.startsWith("video/")) return "canvasA.media.video";
    if (file.type.startsWith("audio/") || isAudioFile(file)) return "canvasA.media.audio";
    if (isTextUploadFile(file)) return "canvasA.media.text";
    return "canvasPage.upload.file";
}
