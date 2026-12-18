// 生成中统一视觉面（取景扫描光幕）：画布节点与首页创作卡片共用同一套结构与 .canvas-gen-* 样式。

import { AlertTriangle, Sparkles } from "@/components/ui/icons";
import { type GenerationPhase, type generationTaskSavingState } from "@/lib/generation-task-display";
import { type CSSProperties, type ReactNode } from "react";

const LOADING_STEP_COUNT = 4;

export function generationLoadingStepIndex(phase: GenerationPhase): 0 | 1 | 2 | 3 {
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

export interface GenerationLoadingSurfaceProps {
    phase: GenerationPhase;
    saving?: ReturnType<typeof generationTaskSavingState>;
    syncInterrupted?: boolean;
    title: string;
    metas?: Array<string | null | undefined | false>;
    hint?: string;
    hintTitle?: string;
    diagnostic?: string;
    backdrop?: ReactNode;
    topLeft?: ReactNode;
    footer?: ReactNode;
    className?: string;
    style?: CSSProperties;
}

export function GenerationLoadingSurface({
    phase,
    saving,
    syncInterrupted = false,
    title,
    metas,
    hint,
    hintTitle,
    diagnostic,
    backdrop,
    topLeft,
    footer,
    className,
    style,
}: GenerationLoadingSurfaceProps) {
    const uncertain = phase === "uncertain";
    const activeStep = generationLoadingStepIndex(phase);
    const metaItems = metas?.filter((item): item is string => Boolean(item)) ?? [];

    return (
        <div
            className={className ? `canvas-gen-state ${className}` : "canvas-gen-state"}
            data-phase={phase}
            data-saving={saving}
            data-sync={syncInterrupted ? "interrupted" : undefined}
            style={style}
        >
            {topLeft}
            {uncertain ? (
                <>
                    <span className="canvas-gen-indicator" aria-hidden="true">
                        <AlertTriangle />
                    </span>
                    <span className="canvas-gen-copy">
                        <span className="canvas-gen-title" role="status">
                            {title}
                        </span>
                        {metaItems.map((meta, index) => (
                            <span key={index} className="canvas-gen-meta">
                                {meta}
                            </span>
                        ))}
                        {diagnostic ? (
                            <span className="canvas-gen-diagnostic" title={diagnostic}>
                                {diagnostic}
                            </span>
                        ) : hint ? (
                            <span className="canvas-gen-hint" title={hintTitle || hint}>
                                {hint}
                            </span>
                        ) : null}
                    </span>
                    {footer}
                </>
            ) : (
                <>
                    {backdrop}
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
                        {metaItems.map((meta, index) => (
                            <span key={index} className="canvas-gen-meta">
                                {meta}
                            </span>
                        ))}
                        {diagnostic ? (
                            <span className="canvas-gen-diagnostic" title={diagnostic}>
                                {diagnostic}
                            </span>
                        ) : hint ? (
                            <span className="canvas-gen-hint" title={hintTitle || hint}>
                                {hint}
                            </span>
                        ) : null}
                    </span>
                    {footer ?? (
                        <span className="canvas-gen-pips" aria-hidden="true">
                            {Array.from({ length: LOADING_STEP_COUNT }, (_, idx) => (
                                <i key={idx} data-state={idx < activeStep ? "done" : idx === activeStep ? "active" : "todo"} />
                            ))}
                        </span>
                    )}
                </>
            )}
        </div>
    );
}
