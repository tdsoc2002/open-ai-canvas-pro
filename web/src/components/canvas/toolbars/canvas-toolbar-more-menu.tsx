import { motion, useIsPresent, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, type MouseEvent } from "react";
import type { FloatingDockCommand } from "@/components/ui/aceternity/floating-dock";
import { aceternityMotion } from "@/lib/aceternity-motion";

type Props = {
    id: string;
    label: string;
    x?: string;
    commands: FloatingDockCommand[];
    destructive: FloatingDockCommand[];
    onChoose: (command: FloatingDockCommand, event: MouseEvent<HTMLButtonElement>) => void;
    onDismiss: () => void;
};

export function CanvasToolbarMoreMenu({ id, label, x, commands, destructive, onChoose, onDismiss }: Props) {
    const menuRef = useRef<HTMLDivElement>(null);
    const isPresent = useIsPresent();
    const reducedMotion = useReducedMotion();
    useLayoutEffect(() => {
        menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    }, []);
    const item = (command: FloatingDockCommand) => (
        <button key={command.id} type="button" role={isPresent ? "menuitem" : undefined} tabIndex={-1} disabled={command.disabled} data-danger={command.danger || undefined} onClick={(event) => onChoose(command, event)}>
            {command.icon}
            <span>{command.displayLabel ?? command.label}</span>
        </button>
    );
    return (
        <motion.div
            ref={menuRef}
            role={isPresent ? "menu" : undefined}
            aria-hidden={!isPresent || undefined}
            id={isPresent ? id : undefined}
            aria-label={isPresent ? label : undefined}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.96, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, scale: 0.98, y: 2, pointerEvents: "none" }}
            transition={{
                duration: isPresent ? aceternityMotion.duration.enter : aceternityMotion.duration.exit,
                ease: isPresent ? aceternityMotion.easing.enter : aceternityMotion.easing.exit,
            }}
            className="canvas-toolbar-more-menu"
            style={{ left: x, transformOrigin: "bottom center" }}
            data-canvas-no-zoom
            data-canvas-wheel-scroll
            onWheel={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !(event.relatedTarget instanceof Element && event.relatedTarget.getAttribute("aria-controls") === id)) onDismiss();
            }}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
                buttons[next]?.focus();
            }}
        >
            {commands.map(item)}
            {destructive.length > 0 && (
                <>
                    <div role="separator" />
                    {destructive.map(item)}
                </>
            )}
        </motion.div>
    );
}
