/**
 * 动效配置（对应 #99 动效系统）
 *
 * JS 侧 duration（秒）与 CSS token（毫秒）映射关系：
 *   instant  0.12s ≈ --motion-dur-fast   (150ms)
 *   state    0.20s ≈ --motion-dur-fast   (150ms)
 *   panel    0.32s ≈ --motion-dur-base   (250ms)
 *
 * easing 与 CSS token 映射：
 *   enter  [0.2, 0.85, 0.18, 1] ≈ --motion-ease-out
 *   exit   [0.4, 0, 1, 1]       ≈ --motion-ease-in
 *
 * prefers-reduced-motion 由组件层 useReducedMotion() 控制，
 * CSS 层由 --motion-scale 联动（L0=1 / L1=0.3 / L2=0）。
 */
export const aceternityMotion = {
    duration: {
        pressIn: 0.08,
        exit: 0.11,
        instant: 0.12,
        enter: 0.16,
        state: 0.18,
        spatial: 0.22,
        panel: 0.22,
    },
    spring: {
        tap: { type: "spring" as const, stiffness: 520, damping: 28, mass: 0.6 },
        pill: { type: "spring" as const, stiffness: 420, damping: 34, mass: 0.8 },
        dock: { type: "spring" as const, stiffness: 420, damping: 32, mass: 0.75 },
        surface: { type: "spring" as const, stiffness: 360, damping: 32, mass: 0.85 },
        panel: { type: "spring" as const, stiffness: 360, damping: 34, mass: 0.9 },
    },
    easing: {
        enter: [0.22, 1, 0.36, 1] as const,
        exit: [0.4, 0, 1, 1] as const,
        spring: [0.2, 1.12, 0.32, 1] as const,
    },
} as const;
