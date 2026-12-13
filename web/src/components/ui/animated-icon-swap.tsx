import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

import { aceternityMotion } from "@/lib/aceternity-motion";
import { cn } from "@/lib/utils";

/**
 * 单槽位双态/多态图标切换原语：消除布尔状态切换时 SVG 直接卸载替换的瞬切感。
 */
export function AnimatedIconSwap({
    iconKey,
    children,
    className,
}: {
    iconKey: string;
    children: ReactNode;
    className?: string;
}) {
    const reducedMotion = useReducedMotion();

    if (reducedMotion) {
        return <span className={cn("inline-grid place-items-center", className)}>{children}</span>;
    }

    return (
        <span className={cn("relative inline-grid place-items-center", className)}>
            <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                    key={iconKey}
                    initial={{ opacity: 0, scale: 0.78 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.78 }}
                    transition={{ duration: 0.135, ease: aceternityMotion.easing.enter }}
                    className="inline-grid place-items-center"
                >
                    {children}
                </motion.span>
            </AnimatePresence>
        </span>
    );
}
