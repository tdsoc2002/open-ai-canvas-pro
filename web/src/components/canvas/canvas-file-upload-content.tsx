import { useSyncExternalStore, type CSSProperties } from "react";
import { AlertCircle, ImageUp, FileText, Film, LoaderCircle, Music2 } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { uploadPreviewClarity, uploadVeilOpacity } from "@/lib/canvas/canvas-file-upload";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { setUploadPreviewThumb, subscribeUploadPreviews, UPLOAD_THUMB_FAILED, uploadPreviewThumb, uploadPreviewUrl } from "@/services/canvas-upload-preview";
import { useCanvasNodeActions } from "./canvas-node-action-context";
import "./canvas-file-upload.css";

export function CanvasFileUploadContent({ node, theme, reduceMotion = false }: { node: CanvasNodeData; theme: CanvasTheme; reduceMotion?: boolean }) {
    const { t } = useTranslation();
    const { upload } = useCanvasNodeActions();
    const failed = node.metadata?.fileUpload === "error";
    const queued = node.metadata?.fileUpload === "queued";
    const percent = node.metadata?.fileUploadProgress;
    const saving = !failed && percent === 100;
    const label = t(node.type === CanvasNodeType.Image ? "canvasA.mediaNoun.image" : node.type === CanvasNodeType.Video ? "canvasA.mediaNoun.video" : node.type === CanvasNodeType.Audio ? "canvasA.mediaNoun.audio" : "canvasA.mediaNoun.text");
    const Icon = failed ? AlertCircle : node.type === CanvasNodeType.Video ? Film : node.type === CanvasNodeType.Audio ? Music2 : node.type === CanvasNodeType.Text ? FileText : ImageUp;
    const previewUrl = failed ? "" : uploadPreviewUrl(node.id);
    // 磨砂底图异步生成，生成后只让这个节点重新渲染。
    const thumb = useSyncExternalStore(
        subscribeUploadPreviews,
        () => (failed ? "" : uploadPreviewThumb(node.id)),
        () => "",
    );
    const failure = node.metadata?.fileUploadErrorCode === "interrupted" ? t("canvasPage.upload.interrupted") : node.metadata?.errorDetails;
    const detail = failed ? failure || t("canvasA.fileUpload.retryHint") : saving ? t("canvasA.fileUpload.saving") : percent !== undefined ? t("canvasA.fileUpload.uploadedPercent", { percent }) : t("canvasA.fileUpload.preparing");
    const style = { "--upload-surface": theme.node.fill, "--upload-text": theme.node.text, "--upload-muted": theme.node.muted } as CSSProperties;
    const progressbar = !failed && !queued ? <span role="progressbar" aria-label={t("canvasA.fileUpload.progressLabel", { media: label })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={detail} className="sr-only" /> : null;

    const thumbReady = Boolean(thumb) && thumb !== UPLOAD_THUMB_FAILED;
    if (previewUrl && (thumbReady || (!queued && (node.type === CanvasNodeType.Video || thumb === UPLOAD_THUMB_FAILED || saving)))) {
        const clarity = thumb === UPLOAD_THUMB_FAILED ? 1 : uploadPreviewClarity(percent);
        return (
            <div className="canvas-file-upload" data-preview="true" data-state={queued ? "queued" : saving ? "saving" : "uploading"} data-static={reduceMotion || undefined} style={style}>
                {thumbReady ? <img className="canvas-file-upload-thumb" src={thumb} alt="" aria-hidden="true" draggable={false} /> : null}
                {queued ? null : node.type === CanvasNodeType.Video ? (
                    <video
                        className="canvas-file-upload-preview"
                        style={{ opacity: clarity }}
                        src={previewUrl}
                        muted
                        playsInline
                        preload="metadata"
                        aria-hidden="true"
                        tabIndex={-1}
                        onLoadedData={(event) => setUploadPreviewThumb(node.id, event.currentTarget, event.currentTarget.videoWidth, event.currentTarget.videoHeight)}
                    />
                ) : (
                    <img className="canvas-file-upload-preview" style={{ opacity: clarity }} src={previewUrl} alt="" aria-hidden="true" decoding="async" draggable={false} />
                )}
                <span className="canvas-file-upload-progress" aria-hidden="true">
                    <LoaderCircle className="canvas-file-upload-progress-icon size-4 animate-spin motion-reduce:animate-none" />
                    {`${percent ?? 0}%`}
                </span>
                <span className="sr-only" role="status" aria-live="polite" aria-busy={!queued}>
                    {queued ? t("canvasPage.taskStatus.queued") : t("canvasA.fileUpload.uploadingStatus", { media: label, detail })}
                </span>
                {progressbar}
            </div>
        );
    }

    return (
        <div className="canvas-file-upload" data-state={queued ? "queued" : failed ? "error" : saving ? "saving" : "uploading"} data-static={reduceMotion || failed || queued || undefined} style={style}>
            <div className="canvas-file-upload-glow" aria-hidden="true" style={{ opacity: uploadVeilOpacity(percent) }} />
            <div className="canvas-file-upload-frost" aria-hidden="true" style={{ opacity: uploadVeilOpacity(percent) }} />
            <div className="canvas-file-upload-copy" role="status" aria-live="polite" aria-busy={!failed && !queued}>
                <Icon className="size-5" aria-hidden="true" />
                <span className="canvas-file-upload-label">{queued ? t("canvasPage.taskStatus.queued") : failed ? t("canvasA.fileUpload.incomplete", { media: label }) : t("canvasA.fileUpload.uploading", { media: label })}</span>
                {queued ? null : <span className="canvas-file-upload-detail">{detail}</span>}
                {progressbar}
                {failed && upload ? (
                    <button
                        type="button"
                        data-canvas-no-zoom
                        className="canvas-file-upload-retry"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            upload(node);
                        }}
                    >
                        {t("canvasA.fileUpload.chooseAgain")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}
