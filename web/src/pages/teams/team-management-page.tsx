import { useId, type ReactNode } from "react";
import { ConfigProvider, Tabs, type TabsProps } from "antd";
import type { IconComponent } from "@/components/ui/icons";
import { Crown, UserRound } from "@/components/ui/icons";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { EmptyState } from "@/components/ui/product/empty-state";
import { cn } from "@/lib/utils";
import "./consumption.css";

const teamTableTheme = { components: { Table: { headerBg: "color-mix(in srgb, var(--muted) 55%, var(--card))", headerSplitColor: "transparent" } } };

export type TeamIconTone = "brand" | "images" | "videos" | "texts" | "audios" | "info" | "success" | "warning" | "neutral";

function stringHue(seed: string) {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
    return Math.abs(hash) % 10;
}

function avatarInitial(name: string) {
    const trimmed = name.trim();
    return trimmed ? [...trimmed][0]!.toUpperCase() : "U";
}

export function TeamManagementPage({ children, fill = true }: { children: ReactNode; fill?: boolean }) {
    return (
        <WorkspacePage className={cn("team-full-page", fill && "flex flex-col *:flex *:min-h-full *:grow *:flex-col")}>
            <div className={cn("team-studio-shell", fill && "grow")}>{children}</div>
        </WorkspacePage>
    );
}

export function TeamRolePill({ owner, group }: { owner: boolean; group?: boolean }) {
    const Icon = owner ? Crown : UserRound;
    return (
        <span className="team-role-pill" data-role={owner ? "owner" : "member"}>
            <Icon aria-hidden="true" />
            {owner ? (group ? "组长" : "所有者") : "协作成员"}
        </span>
    );
}

export function TeamIconTile({ icon: Icon, tone = "brand", size = "md" }: { icon: IconComponent; tone?: TeamIconTone; size?: "sm" | "md" | "lg" }) {
    return (
        <span className="team-icon-tile" data-tone={tone} data-size={size === "md" ? undefined : size} aria-hidden="true">
            <Icon className={size === "sm" ? "size-3.5" : "size-4"} />
        </span>
    );
}

export function TeamMemberAvatar({ name, seed, hue: explicitHue, owner = false, size = "md" }: { name: string; seed?: string; hue?: number; owner?: boolean; size?: "sm" | "md" }) {
    const hue = explicitHue !== undefined ? ((explicitHue % 10) + 10) % 10 : stringHue(seed || name);
    return (
        <span className="team-avatar-badge" data-hue={hue} data-owner={owner || undefined} data-size={size === "md" ? undefined : size} aria-hidden="true">
            {owner ? <Crown className={size === "sm" ? "size-3.5" : "size-4"} /> : avatarInitial(name)}
        </span>
    );
}

export function TeamTableTabs({ items, actions }: { items: NonNullable<TabsProps["items"]>; actions?: ReactNode }) {
    return (
        <div className="team-tabbed-table-card">
            <Tabs
                className="team-studio-tabs [&_.ant-tabs-body-holder]:grid"
                classNames={{ body: "grid grid-cols-1", content: "aria-[hidden=false]:grid" }}
                animated={false}
                destroyOnHidden={false}
                tabBarExtraContent={actions ? <div className="workspace-toolbar flex flex-wrap items-center gap-2">{actions}</div> : undefined}
                items={items}
            />
        </div>
    );
}

export function TeamTableSkeleton({ rows = 5, showHeader = true }: { rows?: number; showHeader?: boolean }) {
    return (
        <div className="team-table-skeleton" role="status" aria-label="正在加载列表数据">
            {showHeader ? (
                <div className="team-table-skeleton-head" aria-hidden="true">
                    {[52, 42, 46, 42, 42, 46, 36].map((w, idx) => (
                        <i key={idx} className="team-shimmer h-3" style={{ width: `${w}%`, marginLeft: idx > 0 ? "auto" : undefined }} />
                    ))}
                </div>
            ) : null}
            {Array.from({ length: rows }, (_, row) => (
                <div key={row} className="team-table-skeleton-row" aria-hidden="true">
                    <div className="team-table-skeleton-entity">
                        <i className="team-shimmer size-8 shrink-0" data-box="true" />
                        <div className="team-table-skeleton-lines">
                            <i className="team-shimmer h-3.5" style={{ width: `${48 + ((row * 17) % 34)}%` }} />
                            <i className="team-shimmer h-2.5 w-20" />
                        </div>
                    </div>
                    {[0, 1, 2, 3, 4].map((col) => (
                        <div key={col} className="team-table-skeleton-num">
                            <i className="team-shimmer h-3.5" style={{ width: `${44 + ((row + col) % 3) * 14}px` }} />
                        </div>
                    ))}
                    <i className="team-shimmer ml-auto h-3.5 w-11" />
                </div>
            ))}
        </div>
    );
}

export function TeamTableSection({
    title,
    icon,
    extra,
    borderless = false,
    loading = false,
    refreshing = false,
    children,
    className,
    emptyState,
}: {
    title?: string;
    icon?: IconComponent;
    extra?: ReactNode;
    borderless?: boolean;
    loading?: boolean;
    refreshing?: boolean;
    children: ReactNode;
    className?: string;
    emptyState?: { title: string; icon?: IconComponent };
}) {
    const headingId = useId();
    return (
        <section aria-labelledby={title ? headingId : undefined} className={cn("flex min-w-0 grow flex-col overflow-hidden bg-card [&_.ant-table-placeholder]:hidden", !borderless && "team-table-card rounded-xl border border-border", className)}>
            {title ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-5 py-3">
                    <h2 id={headingId} className="flex items-center gap-2.5 text-sm font-semibold">
                        {icon ? <TeamIconTile icon={icon} size="sm" tone="brand" /> : null}
                        {title}
                    </h2>
                    {extra ? <div className="workspace-toolbar flex flex-wrap items-center gap-2">{extra}</div> : null}
                </div>
            ) : null}
            {refreshing ? <div className="team-loading-bar" aria-hidden="true" /> : null}
            {loading ? <TeamTableSkeleton /> : <ConfigProvider theme={teamTableTheme}>{children}</ConfigProvider>}
            {!loading && emptyState ? <EmptyState className="grow justify-center py-10" size="compact" {...emptyState} /> : null}
        </section>
    );
}
