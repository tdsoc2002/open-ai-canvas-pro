import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { translate } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAppearanceStore } from "@/stores/use-appearance-store";

type PageLoaderProps = {
    label: string;
    detail?: string;
    className?: string;
};

// 启动阶段依次挂载 FullScreenLoader，共享累计耗时以保持副标题计时连续。
const LOADER_HANDOFF_MS = 600;
let bootHandoffEligible = true;
let presentationStartedAt = 0;
let lastUnmountedAt = Number.NEGATIVE_INFINITY;
let mountedLoaders = 0;

function useLoaderTimeline(fullScreen: boolean) {
    const [timeline] = useState(() => {
        const now = performance.now();
        if (!fullScreen) {
            return { "--loader-elapsed": "0ms" } as CSSProperties;
        }
        if (mountedLoaders === 0 && now - lastUnmountedAt > LOADER_HANDOFF_MS) {
            presentationStartedAt = bootHandoffEligible && now < 15000 ? 0 : now;
        }
        return {
            "--loader-elapsed": `${Math.max(0, now - presentationStartedAt)}ms`,
        } as CSSProperties;
    });

    useEffect(() => {
        if (!fullScreen) return;
        bootHandoffEligible = false;
        mountedLoaders += 1;
        return () => {
            mountedLoaders -= 1;
            lastUnmountedAt = performance.now();
        };
    }, [fullScreen]);

    return timeline;
}

function drawMobiusRibbon(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, now: number) {
    const dpr = Math.min(window.devicePixelRatio || 2, 3);
    const size = 80;
    if (canvas.width !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const strokeColor = getComputedStyle(canvas).color || "#18181b";
    const phase = now * 0.0016;
    const segments = 110;
    const center = size / 2;
    const points: Array<{ x: number; y: number; z: number }> = [];

    for (let i = 0; i <= segments; i++) {
        const u = (i / segments) * Math.PI * 2;
        const x3 = 23.5 * Math.cos(u) + 3.6 * Math.cos(2 * u + phase * 1.4);
        const y3 = 18.5 * Math.sin(u) + 4.0 * Math.sin(2 * u - phase);
        const z3 = Math.sin(u + phase) * 0.65 + Math.cos(2 * u - phase * 1.2) * 0.35;
        points.push({ x: center + x3, y: center + y3, z: z3 });
    }

    ctx.strokeStyle = strokeColor;
    ctx.lineCap = "round";
    for (let i = 0; i < segments; i++) {
        const p1 = points[i];
        const p2 = points[i + 1];
        const depth = (p1.z + 1) * 0.5;
        ctx.globalAlpha = 0.16 + depth * 0.8;
        ctx.lineWidth = 0.9 + Math.pow(depth, 1.5) * 2.35;
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
    }
    ctx.globalAlpha = 1;
}

function MobiusRibbon({ appearanceResolved }: { appearanceResolved: boolean }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // 加载组件接力挂载时，首帧要在浏览器绘制前接上全局时间轴。
    useLayoutEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("no-motion");
        if (reduced) {
            drawMobiusRibbon(canvas, ctx, 800);
            return;
        }

        drawMobiusRibbon(canvas, ctx, performance.now());
        let rafId = 0;
        const step = (now: number) => {
            drawMobiusRibbon(canvas, ctx, now);
            rafId = window.requestAnimationFrame(step);
        };
        rafId = window.requestAnimationFrame(step);
        return () => window.cancelAnimationFrame(rafId);
    }, [appearanceResolved]);

    return <canvas ref={canvasRef} className="page-loader-ribbon" aria-hidden="true" />;
}

export function FullScreenLoader({ label = translate("account.ui.loader.label"), detail = translate("account.ui.loader.detail"), className }: Partial<PageLoaderProps>) {
    return <PageLoader fullScreen label={label} detail={detail} className={className} />;
}

export function WorkspaceRouteLoader({ label = translate("account.ui.loader.route") }: { label?: string }) {
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const timer = window.setTimeout(() => setVisible(true), 140);
        return () => window.clearTimeout(timer);
    }, []);

    return <PageLoader label={label} className={cn("workspace-route-loader", visible && "is-visible")} />;
}

function PageLoader({ fullScreen = false, label, detail, className }: PageLoaderProps & { fullScreen?: boolean }) {
    const timeline = useLoaderTimeline(fullScreen);
    const appearanceResolved = useAppearanceStore((state) => state.resolved);
    const copy = (
        <div className="page-loader-copy" style={timeline}>
            <strong key={label}>{label}</strong>
            {detail ? <span key={detail}>{detail}</span> : null}
        </div>
    );

    // 首次打开页面前，所有加载阶段只更新首屏遮罩里的文案。
    const startupStatus = typeof document === "undefined" ? null : document.getElementById("startup-loader-status");
    if (startupStatus) return createPortal(copy, startupStatus);

    return (
        <div
            data-full-screen-loader={fullScreen || undefined}
            data-workspace-route-loader={!fullScreen || undefined}
            data-appearance-resolved={appearanceResolved}
            role="status"
            aria-live="polite"
            aria-label={detail ? translate("account.ui.loader.aria", { label, detail }) : label}
            className={cn("page-loader", fullScreen && "full-screen-loader", className)}
        >
            <MobiusRibbon appearanceResolved={appearanceResolved} />
            {copy}
        </div>
    );
}
