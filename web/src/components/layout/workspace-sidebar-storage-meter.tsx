import { ChevronRight, HardDrive } from "@/components/ui/icons";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";

import { useAccountFileStorageUsage } from "@/hooks/use-account-file-storage-usage";
import { accountStorageMeter, accountStorageStateMessage } from "@/lib/account-storage-usage";
import { cn } from "@/lib/utils";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { progressFillStyle } from "@/lib/progress-fill";

function StorageGlyph() {
    return (
        <span className="app-workspace-sidebar-storage-icon" aria-hidden="true">
            <HardDrive strokeWidth={1.75} />
        </span>
    );
}

export function WorkspaceSidebarStorageMeter({ collapsed, onOpen }: { collapsed: boolean; onOpen?: () => void }) {
    const { t } = useTranslation();
    const query = useAccountFileStorageUsage();
    const meter = accountStorageMeter(query.data);
    const usedText = query.data ? t("account.layout.storage.used", { size: meter.usedLabel }) : query.isError ? t("account.layout.storage.unavailable") : t("account.layout.storage.counting");
    const remainingText = query.data
        ? meter.state === "read_only"
            ? t("account.layout.storage.readOnly")
            : meter.state === "grace"
              ? t("account.layout.storage.over")
              : meter.full
                ? t("account.layout.storage.full")
                : t("account.layout.storage.remaining", { size: meter.remainingLabel })
        : "";
    const totalText = query.data ? t("account.layout.storage.total", { size: meter.totalLabel }) : "";
    const reservedText = meter.reservedLabel ? t("account.layout.storage.reserved", { size: meter.reservedLabel }) : "";
    const summary = query.data ? t("account.layout.storage.summary", { used: [usedText, reservedText].filter(Boolean).join(" · "), remaining: remainingText, total: totalText }) : usedText;
    const stateMessage = accountStorageStateMessage(meter);

    const track = (
        <span
            className="app-workspace-sidebar-storage-track"
            role="progressbar"
            aria-label={t("account.layout.storage.progress")}
            aria-valuemin={0}
            aria-valuemax={query.data?.totalBytes ?? 0}
            aria-valuenow={query.data ? Math.min(meter.occupiedBytes, query.data.totalBytes) : 0}
            aria-valuetext={summary}
        >
            <span style={progressFillStyle(meter.percent)} />
        </span>
    );

    if (query.isError && !query.data) {
        return (
            <div className={cn("app-workspace-sidebar-storage is-error", collapsed && "is-collapsed")}>
                {collapsed ? (
                    <button type="button" title={t("account.layout.storage.retryTitle")} aria-label={t("account.layout.storage.retryLabel")} onClick={() => void query.refetch()}>
                        <StorageGlyph />
                    </button>
                ) : (
                    <>
                        <StorageGlyph />
                        <span>{t("account.layout.storage.unavailable")}</span>
                        <button type="button" onClick={() => void query.refetch()}>
                            {t("common.retry")}
                        </button>
                    </>
                )}
            </div>
        );
    }

    return (
        <Link
            to="/assets"
            onClick={onOpen}
            className={cn(
                "app-workspace-sidebar-storage",
                collapsed && "is-collapsed",
                meter.tone === "warn" && "is-warn",
                (meter.tone === "critical" || meter.state !== "ok") && "is-critical",
                meter.occupiedBytes ? "has-usage" : null,
                query.isPending && !query.data && "is-pending",
            )}
            title={stateMessage ? t("account.layout.storage.titleWithState", { summary, state: stateMessage }) : t("account.layout.storage.title", { summary })}
            aria-label={t("account.layout.storage.label", { summary })}
            aria-busy={query.isPending && !query.data}
            onFocus={() => preloadWorkspaceRoute("/assets")}
            onPointerEnter={() => preloadWorkspaceRoute("/assets")}
        >
            {collapsed ? (
                <>
                    <StorageGlyph />
                    {track}
                </>
            ) : (
                <span className="app-workspace-sidebar-storage-body">
                    <span className="app-workspace-sidebar-storage-meta">
                        <span className="app-workspace-sidebar-storage-used">
                            <StorageGlyph />
                            <span>{usedText}</span>
                        </span>
                        {totalText ? <span className="app-workspace-sidebar-storage-total">{totalText}</span> : null}
                    </span>
                    {track}
                    {reservedText ? <span className="app-workspace-sidebar-storage-remain">{reservedText}</span> : null}
                    <span className="app-workspace-sidebar-storage-foot">
                        {remainingText ? <span className="app-workspace-sidebar-storage-remain">{remainingText}</span> : null}
                        <span className="app-workspace-sidebar-storage-action" aria-hidden="true">
                            {t("account.layout.storage.manage")}
                            <ChevronRight />
                        </span>
                    </span>
                </span>
            )}
        </Link>
    );
}
