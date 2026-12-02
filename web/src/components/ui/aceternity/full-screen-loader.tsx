import { useEffect, useState, type CSSProperties } from "react";

import { translate } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { LoadingClover } from "./loading-clover";

type PageLoaderProps = {
    label: string;
    detail?: string;
    className?: string;
};

// 会话恢复、客户端初始化与路由壳在刷新期间会依次接力挂载 FullScreenLoader。
// 统一对齐全局时钟与累计耗时，保证流水线动效和渐近进度条跨阶段连续推进、不归零闪烁。
const LOADER_HANDOFF_MS = 600;
let bootHandoffEligible = true;
let presentationStartedAt = 0;
let lastUnmountedAt = Number.NEGATIVE_INFINITY;
let mountedLoaders = 0;

function useLoaderTimeline(fullScreen: boolean) {
    const [timeline] = useState(() => {
        const now = performance.now();
        if (!fullScreen) {
            return { "--loader-clock": `${now}ms`, "--loader-elapsed": "0ms" } as CSSProperties;
        }
        if (mountedLoaders === 0 && now - lastUnmountedAt > LOADER_HANDOFF_MS) {
            presentationStartedAt = bootHandoffEligible && now < 15000 ? 0 : now;
        }
        return {
            "--loader-clock": `${now}ms`,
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

    return (
        <div
            data-full-screen-loader={fullScreen || undefined}
            data-workspace-route-loader={!fullScreen || undefined}
            data-appearance-resolved={appearanceResolved}
            role="status"
            aria-live="polite"
            aria-label={detail ? translate("account.ui.loader.aria", { label, detail }) : label}
            className={cn("page-loader", fullScreen && "full-screen-loader", className)}
            style={timeline}
        >
            <div className="page-loader-stage" aria-hidden="true">
                <span className="page-loader-frame">
                    <i />
                    <i />
                    <i />
                    <i />
                </span>
                <span className="page-loader-node is-script">
                    <i />
                    <i />
                    <i />
                </span>
                <span className="page-loader-link is-in">
                    <i />
                </span>
                <span className="page-loader-core" />
                <span className="page-loader-link is-out">
                    <i />
                </span>
                <span className="page-loader-node is-frames">
                    <i />
                    <i />
                    <i />
                    <i />
                </span>
            </div>
            <LoadingClover />
            <div className="page-loader-copy">
                <div className="page-loader-progress" aria-hidden="true">
                    <i />
                </div>
                <strong key={label}>{label}</strong>
                {detail ? <span key={detail}>{detail}</span> : null}
            </div>
        </div>
    );
}
