import { Alert, Button, Image as AntImage } from "antd";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";

import { currentLocale, translate } from "@/i18n";
import { AnnouncementContent } from "@/components/ui/announcement-content";
import { ArrowRight, Bell, CircleAlert, Info, Pin, ShieldAlert, UserPlus, Wrench, type IconComponent } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { EmptyState } from "@/components/ui/product/empty-state";
import { announcementImageUrl, type AnnouncementLevel, type SystemAnnouncement } from "@/services/api/announcements";
import type { TeamInvitation } from "@/services/api/teams";

type InvitationAction = "accept" | "reject";

type InvitationFeed = {
    items: TeamInvitation[];
    responding?: { id: string; action: InvitationAction };
    onRespond: (id: string, action: InvitationAction) => void;
};

type AnnouncementTimelineModalProps = {
    open: boolean;
    announcements: SystemAnnouncement[];
    invitationFeed?: InvitationFeed;
    loading?: boolean;
    error?: string;
    automaticPrompt?: boolean;
    onClose: () => void;
    onDismissOnce?: () => void;
    onDismissToday?: () => void;
    onRetry?: () => void;
};

type Notification = { type: "announcement"; announcement: SystemAnnouncement; timestamp: string; pinned: boolean } | { type: "invitation"; invitation: TeamInvitation; timestamp: string; pinned: false };

const levelIcons: Record<AnnouncementLevel, IconComponent> = {
    info: Info,
    success: Wrench,
    warning: CircleAlert,
    critical: ShieldAlert,
};

export function AnnouncementTimelineModal({ open, announcements, invitationFeed, loading = false, error, automaticPrompt = false, onClose, onDismissOnce, onDismissToday, onRetry }: AnnouncementTimelineModalProps) {
    const { t } = useTranslation();
    const notifications: Notification[] = [
        ...announcements.map((announcement): Notification => ({ type: "announcement", announcement, timestamp: announcement.publishedAt, pinned: announcement.pinned })),
        ...(invitationFeed?.items.map((invitation): Notification => ({ type: "invitation", invitation, timestamp: invitation.createdAt, pinned: false })) ?? []),
    ];
    notifications.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.timestamp) - Date.parse(a.timestamp));

    return (
        <AppModal
            flush
            open={open}
            width={760}
            onCancel={onClose}
            title={
                <div className="flex min-h-16 items-center gap-3 py-3 pl-5 pr-16 text-lg font-semibold text-foreground sm:pl-7">
                    <span className="grid size-9 shrink-0 place-items-center rounded-[var(--r-md)] bg-muted text-foreground">
                        <Bell aria-hidden size={18} />
                    </span>
                    {t(automaticPrompt ? "account.layout.announcements.title" : "settings.preferences.notifications")}
                </div>
            }
            styles={{
                container: {
                    display: "flex",
                    flexDirection: "column",
                    height: "min(36rem, calc(100dvh - 2rem))",
                    border: "var(--stroke-1) solid var(--border)",
                    background: "var(--card)",
                },
                header: { flexShrink: 0, margin: 0, padding: 0, borderBottom: "var(--stroke-1) solid var(--border)", background: "transparent" },
                close: { top: "var(--space-4)", insetInlineEnd: "var(--space-5)", width: "var(--space-8)", height: "var(--space-8)", display: "grid", placeItems: "center" },
                body: { display: "flex", flex: 1, flexDirection: "column", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain" },
                footer: { flexShrink: 0, margin: 0, padding: 0, borderTop: "var(--stroke-1) solid var(--border)", background: "transparent" },
            }}
            footer={
                automaticPrompt ? (
                    <div className="flex flex-wrap justify-end gap-2 px-5 py-4 sm:px-7">
                        <Button onClick={onDismissToday}>{t("account.ui.announcements.dismissToday")}</Button>
                        <Button type="primary" onClick={onDismissOnce}>
                            {t("account.ui.announcements.dismissOnce")}
                        </Button>
                    </div>
                ) : null
            }
        >
            {error ? (
                <Alert
                    type="warning"
                    showIcon
                    title={error}
                    action={
                        onRetry ? (
                            <Button size="small" onClick={onRetry}>
                                {t("account.layout.state.reload")}
                            </Button>
                        ) : undefined
                    }
                    className="mx-5 mt-4 shrink-0 sm:mx-7"
                />
            ) : null}
            {notifications.length > 0 ? (
                <ul className="mx-5 my-0 shrink-0 list-none divide-y divide-border p-0 sm:mx-7">
                    {notifications.map((notification) =>
                        notification.type === "announcement" ? (
                            <AnnouncementItem key={`announcement:${notification.announcement.id}`} announcement={notification.announcement} />
                        ) : invitationFeed ? (
                            <InvitationItem key={`invitation:${notification.invitation.id}`} invitation={notification.invitation} invitationFeed={invitationFeed} onClose={onClose} />
                        ) : null,
                    )}
                </ul>
            ) : loading ? (
                <p role="status" className="m-auto px-5 py-6 text-center text-sm text-muted-foreground">
                    {t("account.layout.state.loading")}
                </p>
            ) : error ? null : (
                <EmptyState size="compact" className="m-auto px-5" title={t("account.ui.announcements.empty")} />
            )}
        </AppModal>
    );
}

function NotificationRow({ icon: Icon, label, title, date, children }: { icon: IconComponent; label: ReactNode; title: string; date: string; children?: ReactNode }) {
    return (
        <li className="grid grid-cols-[2.5rem_minmax(0,1fr)] items-start gap-3.5 py-5">
            <span className="grid size-10 place-items-center rounded-[var(--r-lg)] bg-muted text-muted-foreground">
                <Icon aria-hidden size={18} />
            </span>
            <div className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">{label}</span>
                    <time dateTime={date} title={formatDateTime(date)} className="shrink-0 tabular-nums">
                        {relativeTime(date)}
                    </time>
                </div>
                <h3 className="mt-1 break-words text-base font-semibold leading-snug text-foreground">{title}</h3>
                {children}
            </div>
        </li>
    );
}

function AnnouncementItem({ announcement }: { announcement: SystemAnnouncement }) {
    const { t } = useTranslation();
    const level = levelIcons[announcement.level] ? announcement.level : "info";
    return (
        <NotificationRow
            icon={levelIcons[level]}
            label={
                <>
                    {t(`account.ui.announcements.levels.${level}`)}
                    {announcement.pinned ? (
                        <span className="inline-flex items-center gap-1">
                            <Pin aria-hidden size={12} />
                            {t("account.ui.announcements.pinned")}
                        </span>
                    ) : null}
                </>
            }
            title={announcement.title}
            date={announcement.publishedAt}
        >
            {announcement.imageUrl ? (
                <AntImage src={announcementImageUrl(announcement)} alt={t("account.ui.announcements.imageAlt", { title: announcement.title })} preview className="mt-2 max-h-36 max-w-full rounded-[var(--r-md)] border border-border object-contain" />
            ) : null}
            {announcement.content ? <AnnouncementContent content={announcement.content} className="mt-1 text-sm leading-6 text-muted-foreground" /> : null}
        </NotificationRow>
    );
}

function InvitationItem({ invitation, invitationFeed, onClose }: { invitation: TeamInvitation; invitationFeed: InvitationFeed; onClose: () => void }) {
    const { onRespond, responding } = invitationFeed;
    const teamName = invitation.parentName ? `${invitation.parentName} / ${invitation.teamName}` : invitation.teamName;
    return (
        <NotificationRow icon={UserPlus} label={invitation.parentName ? "小组邀请" : "公司邀请"} title={`${invitation.inviterName} 邀请你加入 ${teamName}`} date={invitation.createdAt}>
            {invitation.status === "accepted" ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">已接受</span>
                    <Link className="inline-flex items-center gap-1 font-medium text-[color:var(--brand,var(--primary))]" to={`/teams/${encodeURIComponent(invitation.teamId)}`} onClick={onClose}>
                        进入{invitation.parentName ? "小组" : "公司"}
                        <ArrowRight aria-hidden size={14} />
                    </Link>
                </div>
            ) : (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                        有效期至 <time dateTime={invitation.expiresAt}>{formatDateTime(invitation.expiresAt)}</time>
                    </span>
                    <div className="flex items-center gap-1.5">
                        <Button size="small" type="text" disabled={Boolean(responding)} onClick={() => onRespond(invitation.id, "reject")}>
                            拒绝
                        </Button>
                        <Button size="small" type="primary" loading={responding?.id === invitation.id && responding.action === "accept"} disabled={Boolean(responding)} onClick={() => onRespond(invitation.id, "accept")}>
                            接受邀请
                        </Button>
                    </div>
                </div>
            )}
        </NotificationRow>
    );
}

function formatDateTime(value: string) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "--";
    return new Intl.DateTimeFormat(currentLocale(), { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date).replaceAll("/", "-");
}

function relativeTime(value: string) {
    const timestamp = new Date(value).getTime();
    if (!Number.isFinite(timestamp)) return translate("time.justNow");
    const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
    if (seconds < 60) return translate("time.justNow");
    if (seconds < 3600) return translate("time.minutesAgo", { count: Math.floor(seconds / 60) });
    if (seconds < 86400) return translate("time.hoursAgo", { count: Math.floor(seconds / 3600) });
    if (seconds < 86400 * 7) return translate("time.daysAgo", { count: Math.floor(seconds / 86400) });
    return translate("account.ui.announcements.weeksAgo", { count: Math.floor(seconds / (86400 * 7)) });
}
