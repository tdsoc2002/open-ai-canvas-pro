// 画布节点的运行状态内容：生成中（四段流转：提交中 → 排队中 → 生成中 → 归档中）、失败（重新获取 / 重新保存 / 重新生成）与未知节点兜底。

import { type GenerationTask } from "@/services/api/task-center";
import {
    deliveryAttentionLabel,
    generationPhaseHint,
    generationPhaseLabel,
    generationTaskPhase,
    generationTaskSavingState,
    generationTaskShowsProgress,
    isGenerationTaskSubmissionUncertain,
    type GenerationMediaKind,
    type GenerationPhase,
} from "@/lib/generation-task-display";
import { useTaskElapsed } from "@/hooks/use-task-elapsed";
import { AlertCircle, AlertTriangle, CloudOff, FileText, RefreshCw, RotateCcw, ShieldAlert, Sparkles, type IconComponent } from "@/components/ui/icons";
import { type CSSProperties, type MouseEvent } from "react";
import { canvasNodeVideoPreviewReference } from "@/lib/canvas/canvas-media-preview";
import { canvasNodeCanResyncTask } from "@/lib/canvas/canvas-task-state";
import { CONTENT_MODERATION_ERROR_CODE, generationErrorMessage, isContentModerationError } from "@/lib/generation-error";
import { buildLibTVVideoSourceUrl } from "@/lib/canvas/libtv-import";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeContentProps } from "./canvas-node-content";
import { CanvasWorkspaceVideoThumbnail } from "./canvas-workspace-video-thumbnail";

function canvasNodeGenerationKind(type: CanvasNodeData["type"]): GenerationMediaKind {
    if (type === CanvasNodeType.Video) return "video";
    if (type === CanvasNodeType.Audio) return "audio";
    if (type === CanvasNodeType.Image) return "image";
    return "text";
}

// 画布主题是随画布明暗切换的 JS 对象，这里转成局部 CSS 变量；样式统一写在 globals.css 的 .canvas-gen-*。
function canvasGenerationStateStyle(theme: CanvasTheme): CSSProperties {
    return {
        "--canvas-gen-ink": theme.node.text,
        "--canvas-gen-muted": theme.node.muted,
        "--canvas-gen-surface": theme.node.fill,
        "--canvas-gen-border": theme.node.stroke,
        "--canvas-gen-primary": theme.accent.primary,
        "--canvas-gen-on-primary": theme.accent.onPrimary,
        "--canvas-gen-danger": theme.accent.danger,
    } as CSSProperties;
}

function stopCanvasPointer(event: MouseEvent) {
    event.stopPropagation();
}

function TaskDetailButton({ node, onOpenTaskDetails }: Pick<CanvasNodeContentProps, "node" | "onOpenTaskDetails">) {
    const taskId = node.metadata?.taskId;
    if (!taskId || !onOpenTaskDetails) return null;
    return (
        <button
            type="button"
            className="canvas-gen-detail"
            title={`任务 ${taskId}`}
            onMouseDown={stopCanvasPointer}
            onPointerDown={stopCanvasPointer}
            onClick={(event) => {
                event.stopPropagation();
                onOpenTaskDetails(node);
            }}
        >
            <FileText aria-hidden="true" />
            查看详情
        </button>
    );
}

const LOADING_STEP_COUNT = 4;

function canvasLoadingStepIndex(phase: GenerationPhase): 0 | 1 | 2 | 3 {
    switch (phase) {
        case "submitting":
        case "preparing":
            return 0;
        case "queued":
            return 1;
        case "saving":
        case "finalizing":
            return 3;
        default:
            return 2;
    }
}

export function LoadingContent({ node, theme }: Pick<CanvasNodeContentProps, "node" | "theme">) {
    const metadata = node.metadata;
    const taskId = metadata?.taskId;
    const displayTask = {
        status: (metadata?.taskStatus || "running") as GenerationTask["status"],
        stage: metadata?.taskStage,
        mediaStage: metadata?.taskMediaStage,
        progress: metadata?.taskProgress,
    };
    const workflow = metadata?.imageLayerWorkflow;
    const diagnostic = metadata?.errorDetails ? generationErrorMessage(metadata.errorDetails) : "";
    const taskPhase = taskId ? generationTaskPhase(displayTask) : "submitting";
    const statusUnconfirmed = Boolean(diagnostic && (taskPhase === "queued" || taskPhase === "generating"));
    const phase: GenerationPhase = statusUnconfirmed ? "uncertain" : taskPhase;
    const waitingForSubmission = !taskId && metadata?.serverDelivery && metadata.taskClientOperationId && !metadata.errorDetails;
    const waitingForStatus = Boolean(taskId && !metadata?.taskStatus);
    const kind = canvasNodeGenerationKind(node.type);
    const uncertain = phase === "uncertain";
    const activeStep = canvasLoadingStepIndex(phase);
    const hasPreviousVideo = node.type === CanvasNodeType.Video && Boolean(metadata?.content || metadata?.storageKey);
    const previousCover = hasPreviousVideo ? canvasNodeVideoPreviewReference(node) : null;
    const attention = deliveryAttentionLabel(displayTask.mediaStage);
    const title = statusUnconfirmed
        ? "任务状态待确认"
        : attention ||
          (metadata?.serverDelivery && phase === "finalizing"
              ? "原件已保存，正在同步画布"
              : workflow
                ? workflow.stage === "planning"
                    ? "正在规划拆层"
                    : `正在拆层 · 共 ${workflow.total} 张`
                : metadata?.experimentalLayerPlan?.progress || (waitingForSubmission ? "等待提交" : waitingForStatus ? "正在同步任务状态" : generationPhaseLabel(phase, kind, metadata?.taskStage)));
    const saving = !attention && phase === "saving" ? generationTaskSavingState(metadata?.taskStage) : undefined;
    const startedAt = saving && !diagnostic ? metadata?.taskCreatedAt : undefined;
    const elapsed = useTaskElapsed(startedAt);
    const progress = phase === "generating" && generationTaskShowsProgress(displayTask) ? Math.min(100, Math.round(displayTask.progress!)) : null;
    const hint = uncertain || saving === "retrying" || progress !== null ? generationPhaseHint(phase, kind, metadata?.taskStage) : "";
    return (
        <div className="canvas-gen-state" data-phase={phase} data-saving={saving} style={canvasGenerationStateStyle(theme)}>
            {uncertain ? (
                <>
                    <span className="canvas-gen-indicator" aria-hidden="true">
                        <AlertTriangle />
                    </span>
                    <span className="canvas-gen-copy">
                        <span className="canvas-gen-title" role="status">
                            {title}
                        </span>
                        {diagnostic ? (
                            <span className="canvas-gen-diagnostic" title={diagnostic}>
                                {diagnostic}
                            </span>
                        ) : hint ? (
                            <span className="canvas-gen-hint">{hint}</span>
                        ) : null}
                    </span>
                </>
            ) : (
                <>
                    {hasPreviousVideo ? (
                        <div className="canvas-gen-backdrop" aria-hidden="true">
                            <CanvasWorkspaceVideoThumbnail
                                cover={previousCover?.src}
                                coverStorageKey={previousCover?.storageKey}
                                videoStorageKey={metadata?.storageKey}
                                videoUrl={metadata?.content ? buildLibTVVideoSourceUrl(metadata.content) : undefined}
                                placeholder={null}
                            />
                        </div>
                    ) : null}
                    <span className="canvas-gen-beam" aria-hidden="true" />
                    <span className="canvas-gen-grid" aria-hidden="true" />
                    <span className="canvas-gen-sweep" aria-hidden="true" />
                    <span className="canvas-gen-scan" aria-hidden="true" />
                    <span className="canvas-gen-corners" aria-hidden="true">
                        <i />
                        <i />
                        <i />
                        <i />
                    </span>
                    <span className="canvas-gen-center">
                        <Sparkles className="canvas-gen-sparkle" aria-hidden="true" />
                        <span key={title} className="canvas-gen-label" role="status">
                            {title}
                        </span>
                        {startedAt ? <span className="canvas-gen-meta">任务已用时 {elapsed}</span> : null}
                        {progress !== null ? <span className="canvas-gen-meta">{progress}%</span> : null}
                        {diagnostic ? (
                            <span className="canvas-gen-diagnostic" title={diagnostic}>
                                {diagnostic}
                            </span>
                        ) : hint ? (
                            <span className="canvas-gen-hint" title={hint}>
                                {saving === "retrying" ? "作品已生成，不会重新生成" : hint}
                            </span>
                        ) : null}
                    </span>
                    <span className="canvas-gen-pips" aria-hidden="true">
                        {Array.from({ length: LOADING_STEP_COUNT }, (_, idx) => (
                            <i key={idx} data-state={idx < activeStep ? "done" : idx === activeStep ? "active" : "todo"} />
                        ))}
                    </span>
                </>
            )}
        </div>
    );
}

type CanvasFailureKind = "uncertain" | "moderation" | "recover-media" | "resync" | "failed";
type CanvasFailureView = { kind: CanvasFailureKind; tone: "error" | "warning"; icon: IconComponent; title: string; description: string; detail?: string };

/**
 * 失败态按“用户下一步该做什么”分类，而不是只回显错误原文：
 * 后端未确认失败的只需重新获取，作品已生成但保存失败的只需重新保存，只有真正失败才建议重新生成。
 */
function canvasFailureView(node: CanvasNodeData): CanvasFailureView {
    const metadata = node.metadata;
    const reason = generationErrorMessage(metadata?.errorDetails);
    if (isGenerationTaskSubmissionUncertain({ status: (metadata?.taskStatus || "failed") as GenerationTask["status"], stage: metadata?.taskStage })) {
        return { kind: "uncertain", tone: "warning", icon: AlertTriangle, title: "提交结果待确认", description: "为避免重复扣费，未自动重试，可在详情里核对", detail: reason };
    }
    if (metadata?.generationErrorCode === CONTENT_MODERATION_ERROR_CODE || isContentModerationError(metadata?.errorDetails)) {
        return { kind: "moderation", tone: "error", icon: ShieldAlert, title: "未通过内容审核", description: reason };
    }
    if (metadata?.taskCanRecoverMedia) return { kind: "recover-media", tone: "warning", icon: AlertTriangle, title: "作品保存未完成", description: "作品已生成，重新保存不会重新生成", detail: reason };
    if (canvasNodeCanResyncTask(metadata)) {
        return metadata?.resourceReloadAvailable
            ? { kind: "resync", tone: "warning", icon: CloudOff, title: "作品载入失败", description: "作品已生成，重新获取不会重新生成", detail: reason }
            : { kind: "resync", tone: "warning", icon: CloudOff, title: "状态同步中断", description: "任务仍在后台进行，重新获取不会重新生成", detail: reason };
    }
    if (metadata?.taskStatus === "cancelled") {
        return { kind: "failed", tone: "warning", icon: AlertCircle, title: "已取消", description: reason === "任务已取消" ? "本次生成已取消，可随时重新生成" : reason };
    }
    return { kind: "failed", tone: "error", icon: AlertCircle, title: metadata?.isBatchRoot ? "部分图片未生成" : "生成失败", description: reason };
}

export function ErrorContent({ node, theme, onRetry, onReloadResource, onOpenTaskDetails }: Pick<CanvasNodeContentProps, "node" | "theme" | "onRetry" | "onReloadResource" | "onOpenTaskDetails">) {
    const view = canvasFailureView(node);
    const Icon = view.icon;
    const runAction = (action?: (node: CanvasNodeData) => void) => (event: MouseEvent) => {
        event.stopPropagation();
        action?.(node);
    };
    const actionProps = { type: "button" as const, onMouseDown: stopCanvasPointer, onPointerDown: stopCanvasPointer };
    return (
        <div className="canvas-gen-state is-failure" data-tone={view.tone} style={canvasGenerationStateStyle(theme)}>
            <span className="canvas-gen-indicator" aria-hidden="true">
                <Icon />
            </span>
            <span className="canvas-gen-copy">
                <span className="canvas-gen-title">{view.title}</span>
                <span className="canvas-gen-reason" title={view.detail || view.description}>
                    {view.description}
                </span>
            </span>
            {view.kind === "uncertain" || view.kind === "moderation" ? null : (
                <span className="canvas-gen-actions">
                    {view.kind === "recover-media" ? (
                        <button {...actionProps} className="canvas-gen-action is-primary" onClick={runAction(onRetry)}>
                            <RefreshCw aria-hidden="true" />
                            重新保存
                        </button>
                    ) : view.kind === "resync" ? (
                        <>
                            <button {...actionProps} className="canvas-gen-action is-primary" onClick={runAction(onReloadResource)}>
                                <RefreshCw aria-hidden="true" />
                                重新获取
                            </button>
                            <button {...actionProps} className="canvas-gen-action" onClick={runAction(onRetry)}>
                                <RotateCcw aria-hidden="true" />
                                重新生成
                            </button>
                        </>
                    ) : (
                        <button {...actionProps} className="canvas-gen-action is-primary" onClick={runAction(onRetry)}>
                            <RotateCcw aria-hidden="true" />
                            {node.metadata?.isBatchRoot ? "重新生成失败项" : "重新生成"}
                        </button>
                    )}
                </span>
            )}
            <TaskDetailButton node={node} onOpenTaskDetails={onOpenTaskDetails} />
        </div>
    );
}

export function UnknownNodeContent({ theme }: Pick<CanvasNodeContentProps, "theme">) {
    return (
        <div className="flex h-full w-full items-center justify-center text-sm" style={{ color: theme.node.placeholder }}>
            未知节点
        </div>
    );
}
