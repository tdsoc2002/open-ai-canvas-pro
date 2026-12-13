import { useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Alert, App, Button, Input, Pagination, QRCode } from "antd";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppModal } from "@/components/ui/product/app-modal";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { StatusBadge } from "@/components/ui/base/badges";
import { Clock, Copy, Link2, Plus, Scan, Unlink, UsersRound } from "@/components/ui/icons";
import { useAuthEntry } from "@/hooks/use-auth-entry";
import { teamKeys } from "@/lib/team-query-keys";
import { issueTeamCode, listTeamCodes, revokeTeamCode, submitTeamCode, type TeamInviteLink, type TeamSpace } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";
import "./team-spaces.css";

const joinEvent = "teams:join";
const inviteHash = "#team-invite=";
const pendingInviteKey = "yingce:pending-team-invite";

function invitationCode(input: string) {
    const value = input.trim();
    const prefix = window.location.origin + "/" + inviteHash;
    return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function InviteHeading({ title, subtitle }: { title: string; subtitle?: string }) {
    return (
        <span className="team-modal-heading pr-8">
            <span className="team-modal-heading-icon">
                <UsersRound aria-hidden className="size-5" />
            </span>
            <span className="team-modal-heading-text [overflow-wrap:anywhere]">
                <strong>{title}</strong>
                {subtitle ? <small>{subtitle}</small> : null}
            </span>
        </span>
    );
}

export function openTeamJoin() {
    window.dispatchEvent(new Event(joinEvent));
}

export function TeamJoinDialog() {
    const { hash, pathname, search } = useLocation();
    const navigate = useNavigate();
    const [code, setCode] = useState<string>();
    const { openAuth } = useAuthEntry();
    const userId = useUserStore((state) => state.user?.id);
    const hydrated = useUserStore((state) => state.hydrated);
    const enabled = useUserStore((state) => state.features.teamsEnabled);
    useEffect(() => {
        const show = () => setCode("");
        window.addEventListener(joinEvent, show);
        return () => window.removeEventListener(joinEvent, show);
    }, []);
    useEffect(() => {
        if (!hydrated) return;
        const incomingCode = hash.startsWith(inviteHash) ? hash.slice(inviteHash.length) : undefined;
        if (!userId) {
            if (incomingCode === undefined) return;
            // 登录会重新挂载工作区，第三方登录也会离开页面。邀请码仅在当前标签页内暂存。
            window.sessionStorage.setItem(pendingInviteKey, incomingCode);
            openAuth("login", "/");
        } else {
            const pendingCode = incomingCode ?? window.sessionStorage.getItem(pendingInviteKey);
            if (pendingCode === null) return;
            window.sessionStorage.removeItem(pendingInviteKey);
            setCode(pendingCode);
        }
        if (incomingCode !== undefined) void navigate({ pathname, search, hash: "" }, { replace: true });
    }, [hydrated, hash, openAuth, userId, navigate, pathname, search]);
    if (code === undefined || !userId) return null;
    return <JoinForm key={userId + code} userId={userId} initial={code} enabled={enabled} close={() => setCode(undefined)} />;
}

function JoinForm({ userId, initial, enabled, close }: { userId: string; initial: string; enabled: boolean; close: () => void }) {
    const [input, setInput] = useState(initial);
    const code = invitationCode(input);
    const valid = /^[A-Z2-7]{16}$/i.test(code);
    const formId = useId();
    const [revision, setRevision] = useState(0);
    const client = useQueryClient();
    const navigate = useNavigate();
    // 每次编辑都使旧预览失效，查询键中不保存邀请凭证。
    const preview = useQuery({
        queryKey: ["team-invite-preview", userId, formId, revision],
        queryFn: () => submitTeamCode(code, "preview"),
        enabled: enabled && valid && revision === 0,
        retry: false,
        staleTime: Infinity,
        gcTime: 0,
    });
    const join = useMutation({
        gcTime: 0,
        mutationFn: () => submitTeamCode(code, "join"),
        onSuccess: async (data) => {
            await client.invalidateQueries({ queryKey: teamKeys.all(userId) });
            close();
            navigate(`/teams/${encodeURIComponent(data.teamId)}/members`);
        },
    });
    const target = preview.data;
    const pending = preview.isFetching || join.isPending;
    const error = preview.error ?? join.error;
    const edit = (value: string) => {
        setRevision((current) => current + 1);
        setInput(value);
        join.reset();
    };
    return (
        <AppModal
            width={440}
            title={<InviteHeading title={target?.name ?? "加入公司或小组"} subtitle={target ? (target.parentName ? "加入小组 · " + target.parentName : "加入公司") : undefined} />}
            open
            onCancel={() => {
                if (!join.isPending) close();
            }}
            onOk={() => (target ? join.mutate() : void preview.refetch())}
            okText={target ? "同意加入" : "查看邀请"}
            cancelText={target ? "拒绝" : undefined}
            confirmLoading={pending}
            okButtonProps={{ disabled: !enabled || !valid }}
            cancelButtonProps={{ disabled: join.isPending }}
        >
            <div className="grid gap-3 py-3">
                {target ? (
                    <span>同意后，你将以普通成员身份加入。</span>
                ) : (
                    <Input
                        aria-label="邀请链接或邀请码"
                        prefix={<Link2 aria-hidden className="size-4 text-muted-foreground" />}
                        value={input}
                        size="large"
                        placeholder="粘贴邀请链接或输入 16 位邀请码"
                        disabled={pending}
                        onChange={(e) => edit(e.target.value)}
                        onPressEnter={() => {
                            if (enabled && valid && !pending) void preview.refetch();
                        }}
                    />
                )}
                {!enabled && <Alert type="warning" title="当前未开放协作空间" />}
                {enabled && input && !valid && <span className="text-sm text-muted-foreground">请使用本站的完整邀请链接或 16 位邀请码。</span>}
                {error && <Alert type="error" title={error.message} />}
            </div>
        </AppModal>
    );
}

const inviteDurations = ["1", "7", "30"].map((value) => ({ value, label: value + " 天" }));

type InvitePanel = { action: "create" } | { action: "share" | "revoke"; id: string };

function InviteLinkRow({ link, panel, setPanel, revoke, pending }: { link: TeamInviteLink; panel?: InvitePanel; setPanel: (panel?: InvitePanel) => void; revoke: () => void; pending: boolean }) {
    const { message } = App.useApp();
    const { hostname, origin } = window.location;
    const localAddress = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
    const { code, expired, revokedAt } = link;
    const active = !revokedAt && !expired;
    const displayTime = revokedAt ?? link.expiresAt;
    const url = code && active ? origin + "/" + inviteHash + code : undefined;
    const expanded = panel?.action === "share" && panel.id === link.id;
    const confirming = panel?.action === "revoke" && panel.id === link.id;
    const copy = async (value: string, label: string) => {
        try {
            await navigator.clipboard.writeText(value);
            message.success(label + "已复制");
        } catch {
            setPanel({ action: "share", id: link.id });
            message.error("请选中" + label + "手动复制");
        }
    };
    return (
        <li className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {code ? (
                        <>
                            <strong className="select-all break-all font-mono text-sm tracking-wide">{code}</strong>
                            {active && <Button size="small" type="text" aria-label="复制邀请码" title="复制邀请码" icon={<Copy aria-hidden />} onClick={() => void copy(code, "邀请码")} />}
                        </>
                    ) : (
                        <strong>旧版邀请</strong>
                    )}
                    <StatusBadge tone={active ? "success" : "neutral"} label={revokedAt ? "已停用" : expired ? "已过期" : "有效"} />
                </div>
                <time dateTime={displayTime} className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Clock aria-hidden className="size-4" />
                    {new Date(displayTime).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })} {revokedAt ? "停用" : "到期"}
                </time>
            </div>
            {active && !code && <p className="text-sm text-muted-foreground">已发出的链接仍可使用，旧版邀请码无法找回。</p>}
            {!active ? null : confirming ? (
                <div className="grid gap-3">
                    <p role="alert">停用后，这条链接、二维码和邀请码将立即失效。</p>
                    <div className="flex justify-end gap-2">
                        <Button disabled={pending} onClick={() => setPanel(undefined)}>
                            取消
                        </Button>
                        <Button danger type="primary" loading={pending} onClick={revoke}>
                            确认停用
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-2">
                    {url && (
                        <>
                            <Button icon={<Link2 aria-hidden />} onClick={() => void copy(url, "邀请链接")}>
                                复制链接
                            </Button>
                            <Button icon={<Scan aria-hidden />} aria-expanded={expanded} disabled={pending} onClick={() => setPanel(expanded ? undefined : { action: "share", id: link.id })}>
                                {expanded ? "收起" : localAddress ? "查看链接" : "查看二维码"}
                            </Button>
                        </>
                    )}
                    <Button type="text" className="ml-auto" icon={<Unlink aria-hidden />} disabled={pending} onClick={() => setPanel({ action: "revoke", id: link.id })}>
                        停用
                    </Button>
                </div>
            )}
            {expanded && url && (
                <div className="team-invite-share" data-local-address={localAddress || undefined}>
                    {!localAddress && <QRCode type="svg" aria-label="邀请二维码" value={url} size={168} marginSize={4} bordered={false} color="var(--color-neutral-950)" bgColor="var(--color-neutral-0)" />}
                    <Input aria-label="邀请链接" className="min-w-0 text-ellipsis" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
                </div>
            )}
        </li>
    );
}

function TeamCodeDialog({ space, userId, close }: { space: TeamSpace; userId: string; close: () => void }) {
    const [panel, setPanel] = useState<InvitePanel>();
    const [page, setPage] = useState(1);
    const [days, setDays] = useState("7");
    const { message } = App.useApp();
    const links = useQuery({
        queryKey: [...teamKeys.space(userId, space.id), "invite-links", page],
        queryFn: ({ signal }) => listTeamCodes(space.id, page, signal),
        placeholderData: keepPreviousData,
        retry: false,
        gcTime: 0,
        refetchInterval: ({ state }) => {
            if (!state.data?.links.length || state.status === "error") return false;
            const nextExpiry = state.data.links.reduce((next, link) => (link.expired || link.revokedAt ? next : Math.min(next, Date.parse(link.expiresAt))), Infinity);
            if (nextExpiry === Infinity) return false;
            return Math.min(86_400_000, Math.max(1000, nextExpiry - Date.now()));
        },
    });
    useEffect(() => {
        if (!links.data || links.isPlaceholderData) return;
        const lastPage = Math.max(1, Math.ceil(links.data.total / links.data.pageSize));
        if (page > lastPage) setPage(lastPage);
    }, [links.data, links.isPlaceholderData, page]);
    const manage = useMutation({
        gcTime: 0,
        mutationFn: async (request: { action: "create" } | { action: "revoke"; id: string }) => {
            if (request.action === "create") return issueTeamCode(space.id, Number(days));
            await revokeTeamCode(space.id, request.id);
        },
        onSuccess: async (created) => {
            message.success(created ? "已新增邀请链接" : "已停用这条邀请链接");
            if (created && page !== 1) setPage(1);
            else await links.refetch();
            setPanel(created ? { action: "share", id: created.id } : undefined);
        },
        onError: (err) => message.error(err.message),
    });
    const creating = panel?.action === "create" || links.data?.total === 0;
    return (
        <AppModal
            open
            width={536}
            title={<InviteHeading title={space.name} subtitle={space.parentId ? "仅本公司成员可加入小组" : "邀请加入公司"} />}
            footer={null}
            onCancel={() => {
                if (!manage.isPending) close();
            }}
        >
            {links.isPending ? (
                <p role="status" className="py-4 text-sm text-muted-foreground">
                    正在读取邀请链接…
                </p>
            ) : links.isError ? (
                <Alert type="error" title="无法读取邀请链接" description={links.error.message} action={<Button onClick={() => void links.refetch()}>重试</Button>} />
            ) : creating ? (
                <div className="grid gap-5 pt-2">
                    <div className="grid gap-2">
                        <span className="flex items-center gap-2 text-sm font-medium">
                            <Clock aria-hidden className="size-4 text-muted-foreground" />
                            邀请有效期
                        </span>
                        <SegmentedControl block ariaLabel="邀请有效期" value={days} onChange={setDays} disabled={manage.isPending} options={inviteDurations} />
                    </div>
                    <div className="team-invite-actions">
                        {links.data.total > 0 && (
                            <Button disabled={manage.isPending} onClick={() => setPanel(undefined)}>
                                取消
                            </Button>
                        )}
                        <Button type="primary" block={!links.data.total} icon={<Plus aria-hidden />} loading={manage.isPending} onClick={() => manage.mutate({ action: "create" })}>
                            生成邀请链接
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid min-w-0 gap-3 pt-2">
                    <div className="flex items-center justify-between gap-2">
                        <strong>邀请链接（{links.data.total}）</strong>
                        <Button type="primary" icon={<Plus aria-hidden />} disabled={manage.isPending || links.isPlaceholderData} onClick={() => setPanel({ action: "create" })}>
                            新增邀请
                        </Button>
                    </div>
                    <ul
                        key={links.data.page}
                        aria-busy={links.isPlaceholderData}
                        inert={links.isPlaceholderData}
                        data-paginated={links.data.total > links.data.pageSize}
                        className="grid max-h-[55dvh] min-w-0 list-none content-start gap-3 overflow-y-auto overscroll-contain p-0 aria-busy:opacity-60 data-[paginated=true]:h-[318px]"
                    >
                        {links.data.links.map((link) => (
                            <InviteLinkRow key={link.id} link={link} panel={panel} setPanel={setPanel} pending={manage.isPending} revoke={() => manage.mutate({ action: "revoke", id: link.id })} />
                        ))}
                    </ul>
                    <Pagination
                        aria-label="邀请链接分页"
                        align="center"
                        size="small"
                        current={page}
                        total={links.data.total}
                        pageSize={links.data.pageSize}
                        showSizeChanger={false}
                        showLessItems
                        hideOnSinglePage
                        disabled={manage.isPending}
                        onChange={(next) => {
                            setPanel(undefined);
                            setPage(next);
                        }}
                    />
                </div>
            )}
        </AppModal>
    );
}

export function TeamCodeButton({ space }: { space: TeamSpace }) {
    const [open, setOpen] = useState(false);
    const userId = useUserStore((state) => state.user?.id);
    return (
        <>
            <Button type="primary" icon={<Link2 aria-hidden />} onClick={() => setOpen(true)}>
                链接与二维码
            </Button>
            {open && userId && <TeamCodeDialog key={userId + ":" + space.id} space={space} userId={userId} close={() => setOpen(false)} />}
        </>
    );
}
