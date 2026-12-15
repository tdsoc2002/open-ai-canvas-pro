// 节点提示词编辑器的高度拖拽与展开弹窗尺寸控制。

import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useRef } from "react";
import { useTranslation } from "react-i18next";
import { clampPromptEditorModalSize } from "@/lib/canvas/canvas-prompt-editor-size";

const PROMPT_EDITOR_MIN_HEIGHT = 72;
const PROMPT_EDITOR_EXPANDED_MIN_HEIGHT = 280;
const PROMPT_EDITOR_VERTICAL_PADDING = 16;
const PROMPT_EDITOR_MAX_LINES = 10;
const PROMPT_EDITOR_EXPANDED_MAX_LINES = 18;

export function PromptResizeHandle({ height, min, max, onResize }: { height: number; min: number; max: number; onResize: (height: number) => void }) {
    const { t } = useTranslation();
    const dragRef = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null);

    const finishResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        dragRef.current = null;
    };

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key === "ArrowUp") {
            event.preventDefault();
            onResize(Math.max(min, height - 8));
        } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onResize(Math.min(max, height + 8));
        } else if (event.key === "Home") {
            event.preventDefault();
            onResize(min);
        } else if (event.key === "End") {
            event.preventDefault();
            onResize(max);
        }
    };

    return (
        <button
            type="button"
            className="canvas-node-composer-resize-handle"
            role="separator"
            aria-label={t("canvasB.promptResize.inputHeight")}
            aria-orientation="horizontal"
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={Math.round(height)}
            onKeyDown={handleKeyDown}
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startHeight: height };
                event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
                const drag = dragRef.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
                    dragRef.current = null;
                    return;
                }
                if ((event.buttons & 1) === 0) {
                    finishResize(event);
                    return;
                }
                onResize(Math.min(max, Math.max(min, drag.startHeight + event.clientY - drag.startY)));
            }}
            onPointerUp={finishResize}
            onPointerCancel={finishResize}
            onLostPointerCapture={(event) => {
                if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
            }}
        >
            <span aria-hidden />
        </button>
    );
}

export function PromptModalResizeHandle({ accent }: { accent: string }) {
    const { t } = useTranslation();
    const dragRef = useRef<{ pointerId: number; axis: "width" | "height"; start: number; size: { width: number; height: number }; modal: HTMLElement } | null>(null);

    const measure = (button: HTMLButtonElement) => {
        const modal = button.closest<HTMLElement>(".canvas-prompt-editor-modal");
        const panel = button.parentElement;
        if (!modal || !panel) return;
        return { modal, size: { width: panel.offsetWidth, height: panel.offsetHeight } };
    };

    // 拖动只改变当前弹窗的布局，避免每次 pointermove 都重新渲染包含 Portal 的整棵创作面板。
    const resize = (modal: HTMLElement, axis: "width" | "height", size: { width: number; height: number }, delta: number) => {
        const next = clampPromptEditorModalSize({ ...size, [axis]: size[axis] + delta }, { width: window.innerWidth, height: window.innerHeight });
        const property = `--canvas-prompt-modal-${axis}`;
        const value = `${next[axis]}px`;
        if (modal.style.getPropertyValue(property) !== value) modal.style.setProperty(property, value);
    };

    const finishResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        dragRef.current = null;
    };

    const resizeKey = (axis: "width" | "height", event: ReactKeyboardEvent<HTMLButtonElement>) => {
        const negative = axis === "width" ? event.key === "ArrowLeft" : event.key === "ArrowUp";
        const positive = axis === "width" ? event.key === "ArrowRight" : event.key === "ArrowDown";
        if (!negative && !positive) return;
        event.preventDefault();
        event.stopPropagation();
        const base = measure(event.currentTarget);
        if (!base) return;
        const step = event.shiftKey ? 80 : 24;
        resize(base.modal, axis, base.size, positive ? step : -step);
    };

    const startResize = (axis: "width" | "height", event: ReactPointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.stopPropagation();
        const base = measure(event.currentTarget);
        if (!base) return;
        dragRef.current = { pointerId: event.pointerId, axis, start: axis === "width" ? event.clientX : event.clientY, ...base };
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    const moveResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
            dragRef.current = null;
            return;
        }
        if ((event.buttons & 1) === 0) {
            finishResize(event);
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const pointer = drag.axis === "width" ? event.clientX : event.clientY;
        resize(drag.modal, drag.axis, drag.size, 2 * (pointer - drag.start));
    };

    const trackPointer = {
        onPointerMove: moveResize,
        onPointerUp: finishResize,
        onPointerCancel: finishResize,
        onLostPointerCapture: (event: ReactPointerEvent<HTMLButtonElement>) => {
            if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
        },
    };

    return (
        <>
            <button
                type="button"
                className="canvas-prompt-modal-resize-width"
                role="separator"
                aria-orientation="vertical"
                aria-label={t("canvasB.promptResize.widthLabel")}
                title={t("canvasB.promptResize.widthTitle")}
                style={{ "--prompt-resize-accent": accent } as CSSProperties}
                onKeyDown={(event) => resizeKey("width", event)}
                onPointerDown={(event) => startResize("width", event)}
                {...trackPointer}
            >
                <span aria-hidden />
            </button>
            <button
                type="button"
                className="canvas-prompt-modal-resize-height"
                role="separator"
                aria-orientation="horizontal"
                aria-label={t("canvasB.promptResize.heightLabel")}
                title={t("canvasB.promptResize.heightTitle")}
                style={{ "--prompt-resize-accent": accent } as CSSProperties}
                onKeyDown={(event) => resizeKey("height", event)}
                onPointerDown={(event) => startResize("height", event)}
                {...trackPointer}
            >
                <span aria-hidden />
            </button>
        </>
    );
}

export function promptEditorBounds(expanded: boolean, shelfHeight: number, fontSize = 16, minContentHeight = expanded ? PROMPT_EDITOR_EXPANDED_MIN_HEIGHT : PROMPT_EDITOR_MIN_HEIGHT) {
    const min = minContentHeight + shelfHeight;
    const lineHeight = Math.ceil(fontSize * 1.6);
    const maxLines = expanded ? PROMPT_EDITOR_EXPANDED_MAX_LINES : PROMPT_EDITOR_MAX_LINES;
    const max = Math.max(min, lineHeight * maxLines + PROMPT_EDITOR_VERTICAL_PADDING + shelfHeight);
    return { min, max };
}

export function clampPromptHeight(height: number, bounds: { min: number; max: number }) {
    return Math.min(bounds.max, Math.max(bounds.min, height));
}
