import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Tag } from "antd";
import { lazy, Suspense, useEffect, useEffectEvent, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { aceternityMotion } from "@/lib/aceternity-motion";
import { getAnnouncementFeed, markAnnouncementsRead } from "@/services/api/announcements";
import { Bell } from "@/components/ui/icons";
import { OPEN_INVITATIONS_EVENT, useTeamInvitations } from "./team-invitation-center";

const AnnouncementTimelineModal = lazy(() => import("@/components/ui/aceternity/announcement-timeline-modal").then((module) => ({ default: module.AnnouncementTimelineModal })));

const ANNOUNCEMENT_REFRESH_INTERVAL_MS = 5 * 60_000;
const ANNOUNCEMENT_CACHE_TTL_MS = 60_000;
const ANNOUNCEMENT_DISMISS_TODAY_PREFIX = "yingce.announcements.dismiss-today";
const ANNOUNCEMENT_DISMISS_SESSION_PREFIX = "yingce.announcements.dismiss-session";

type AnnouncementFeed = Awaited<ReturnType<typeof getAnnouncementFeed>>;

type SystemAnnouncementCenterProps = {
    userId: string;
    className?: string;
    style?: CSSProperties;
    showLabel?: boolean;
    labelClassName?: string;
    /** 兼容旧调用：入口按钮已统一为只变色、不位移不缩放（docs/ui-design-system.md §3.0）。 */
    staticMotion?: boolean;
    autoOpen?: boolean;
    includeTeamInvitations?: boolean;
};

export function SystemAnnouncementCenter({ userId, className, style, showLabel = false, labelClassName, autoOpen = false, includeTeamInvitations = false }: SystemAnnouncementCenterProps) {
    const { t } = useTranslation();
    const reducedMotion = useReducedMotion();
    const queryClient = useQueryClient();
    const [open, setOpen] = useState(false);
    const [automaticPrompt, setAutomaticPrompt] = useState(false);
    const [dismissedFingerprint, setDismissedFingerprint] = useState("");
    const queryKey = ["system-announcements", userId] as const;
    const feedQuery = useQuery({
        queryKey,
        queryFn: getAnnouncementFeed,
        enabled: Boolean(userId),
        staleTime: ANNOUNCEMENT_CACHE_TTL_MS,
        refetchInterval: ANNOUNCEMENT_REFRESH_INTERVAL_MS,
        // 公告在打开面板时会显式 refetch；不把浏览器 focus 变成每个工作区实例的请求触发器。
        refetchOnWindowFocus: false,
    });
    const announcements = feedQuery.data?.announcements || [];
    const unreadCount = Math.max(0, feedQuery.data?.unreadCount || 0);
    const { acceptedInvitation, invitations, respond } = useTeamInvitations(userId, includeTeamInvitations);
    const pendingInvitations = includeTeamInvitations && !invitations.isError ? (invitations.data ?? []) : [];
    const invitationItems = acceptedInvitation ? [...pendingInvitations.filter((invitation) => invitation.id !== acceptedInvitation.id), acceptedInvitation] : pendingInvitations;
    const pendingInvitationCount = pendingInvitations.length;
    const notificationCount = unreadCount + pendingInvitationCount;
    const title = t("settings.preferences.notifications");
    const label = unreadCount ? t("account.layout.announcements.unreadLabel", { count: unreadCount }) : title;
    const showInvitations = includeTeamInvitations && !automaticPrompt;
    const errors = [feedQuery.error && (feedQuery.error.message || t("account.layout.announcements.loadFailed")), showInvitations && invitations.error && `邀请读取失败 · ${invitations.error.message}`].filter(Boolean);

    useEffect(() => {
        if (!autoOpen || open || !feedQuery.isSuccess || announcements.length === 0) return;
        const fingerprint = announcementFeedFingerprint(announcements);
        if (!fingerprint || fingerprint === dismissedFingerprint || announcementAutoPromptSuppressed(userId, fingerprint)) return;
        setAutomaticPrompt(true);
        setOpen(true);
    }, [announcements, autoOpen, dismissedFingerprint, feedQuery.isSuccess, open, unreadCount, userId]);

    const openNotifications = async () => {
        setAutomaticPrompt(false);
        setOpen(true);
        if (includeTeamInvitations) void invitations.refetch();
        const feed = (await feedQuery.refetch()).data;
        if (!feed?.unreadCount) return;
        try {
            const result = await markAnnouncementsRead(feed.announcements.map((announcement) => announcement.id));
            const nextUnreadCount = Math.max(0, result.unreadCount || 0);
            queryClient.setQueryData<AnnouncementFeed>(queryKey, (current) => (current ? { ...current, unreadCount: nextUnreadCount } : current));
            if (nextUnreadCount > 0) void queryClient.invalidateQueries({ queryKey });
        } catch {
            // 已读状态是辅助读路径，失败时保留角标，下一次打开或轮询会继续尝试同步。
        }
    };

    const onOpenTeamInvitations = useEffectEvent(() => void openNotifications());
    useEffect(() => {
        if (!includeTeamInvitations) return;
        const show = () => onOpenTeamInvitations();
        window.addEventListener(OPEN_INVITATIONS_EVENT, show);
        return () => window.removeEventListener(OPEN_INVITATIONS_EVENT, show);
    }, [includeTeamInvitations]);

    const dismissAutomaticPrompt = (duration: "once" | "today") => {
        const fingerprint = announcementFeedFingerprint(announcements);
        if (fingerprint) setDismissedFingerprint(fingerprint);
        if (fingerprint) rememberAnnouncementDismissalSession(userId, fingerprint);
        if (duration === "today") rememberAnnouncementDismissalToday(userId, fingerprint);
        setAutomaticPrompt(false);
        setOpen(false);
    };

    return (
        <>
            <button
                type="button"
                className={className}
                style={style}
                onClick={() => void openNotifications()}
                aria-label={pendingInvitationCount ? `${label}，${pendingInvitationCount} 个待处理团队邀请` : label}
                aria-haspopup="dialog"
                title={title}
                data-icon-only={showLabel ? undefined : true}
            >
                <span className="relative shrink-0">
                    <Bell size={16} />
                    <AnimatePresence initial={false}>
                        {notificationCount > 0 ? (
                            <motion.span
                                key="unread-dot"
                                initial={reducedMotion ? false : { opacity: 0, scale: 0.5 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 0.6 }}
                                transition={aceternityMotion.spring.dock}
                                className="absolute -right-1 -top-1 size-2 rounded-full border border-background bg-red-500"
                                aria-hidden
                            />
                        ) : null}
                    </AnimatePresence>
                </span>
                {showLabel ? (
                    <span className={`min-w-0 flex-1 items-center justify-between gap-2 whitespace-nowrap ${labelClassName || ""}`}>
                        <span>{title}</span>
                        <Tag color={notificationCount > 0 ? "gold" : undefined} className="!m-0 !min-w-6 !px-2 !text-center !text-[var(--fs-micro)] !font-medium !leading-[18px] tabular-nums">
                            {announcements.length + pendingInvitationCount}
                        </Tag>
                    </span>
                ) : null}
            </button>
            {open ? (
                <Suspense fallback={null}>
                    <AnnouncementTimelineModal
                        open
                        announcements={announcements}
                        invitationFeed={
                            showInvitations
                                ? {
                                      items: invitationItems,
                                      onRespond: (id, action) => respond.mutate({ id, action }),
                                      responding: respond.isPending ? respond.variables : undefined,
                                  }
                                : undefined
                        }
                        loading={feedQuery.isPending || (showInvitations && invitations.isPending)}
                        error={errors.join(" · ")}
                        automaticPrompt={automaticPrompt}
                        onClose={() => dismissAutomaticPrompt("once")}
                        onDismissOnce={() => dismissAutomaticPrompt("once")}
                        onDismissToday={() => dismissAutomaticPrompt("today")}
                        onRetry={() => {
                            if (feedQuery.isError) void feedQuery.refetch();
                            if (showInvitations && invitations.isError) void invitations.refetch();
                        }}
                    />
                </Suspense>
            ) : null}
        </>
    );
}

function announcementFeedFingerprint(announcements: AnnouncementFeed["announcements"]) {
    return announcements
        .map((announcement) => `${announcement.id}:${announcement.publishedAt}`)
        .sort()
        .join("|");
}

function announcementAutoPromptSuppressed(userId: string, fingerprint: string) {
    if (hasAnnouncementDismissalSession(userId, fingerprint)) return true;
    try {
        const value = localStorage.getItem(`${ANNOUNCEMENT_DISMISS_TODAY_PREFIX}.${userId}`);
        const parsed = value ? (JSON.parse(value) as { date?: string; fingerprint?: string }) : null;
        return parsed?.date === localDateKey() && parsed.fingerprint === fingerprint;
    } catch {
        return false;
    }
}

function hasAnnouncementDismissalSession(userId: string, fingerprint: string) {
    try {
        return sessionStorage.getItem(`${ANNOUNCEMENT_DISMISS_SESSION_PREFIX}.${userId}`) === fingerprint;
    } catch {
        return false;
    }
}

function rememberAnnouncementDismissalSession(userId: string, fingerprint: string) {
    try {
        sessionStorage.setItem(`${ANNOUNCEMENT_DISMISS_SESSION_PREFIX}.${userId}`, fingerprint);
    } catch {
        // sessionStorage 不可用时保留页内 dismissedFingerprint 作为降级。
    }
}

function rememberAnnouncementDismissalToday(userId: string, fingerprint: string) {
    try {
        localStorage.setItem(`${ANNOUNCEMENT_DISMISS_TODAY_PREFIX}.${userId}`, JSON.stringify({ date: localDateKey(), fingerprint }));
    } catch {
        // 浏览器禁用存储时仍允许关闭弹窗，本次组件生命周期内不会重复打开。
    }
}

function localDateKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
