import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Input, type InputRef } from "antd";
import { useNavigate } from "react-router";
import { Select } from "@/components/ui/base/select";
import { AppModal } from "@/components/ui/product/app-modal";
import { teamKeys } from "@/lib/team-query-keys";
import { canCreateIn, createTeam, createTeamGroup, listTeamMembers, listTeams } from "@/services/api/teams";
import "./team-spaces.css";

const OPEN_TEAM_CREATION_EVENT = "teams:open-creation";

export function openTeamCreation(parentId = "") {
    window.dispatchEvent(new CustomEvent<string>(OPEN_TEAM_CREATION_EVENT, { detail: parentId }));
}

export function TeamCreationDialog({ userId }: { userId: string }) {
    const [open, setOpen] = useState(false);
    const [parentId, setParentId] = useState("");
    const [leader, setLeader] = useState("");
    const [name, setName] = useState("");
    const nameInput = useRef<InputRef>(null);
    const fieldId = useId();
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const teams = useQuery({ queryKey: teamKeys.list(userId), queryFn: ({ signal }) => listTeams(signal), enabled: open && !!parentId, staleTime: 15_000 });
    const parent = teams.data?.find((item) => item.id === parentId && canCreateIn(item));
    const kind = parentId ? "小组" : "公司";
    const canAssign = parent?.role === "owner" || parent?.role === "admin";
    const members = useQuery({ queryKey: [...teamKeys.space(userId, parentId), "members", parent?.role], queryFn: ({ signal }) => listTeamMembers(parentId, signal), enabled: open && canAssign });
    const canCreate = Boolean(name.trim() && (!parentId || (teams.isSuccess && parent)) && (!leader || canAssign));

    useEffect(() => {
        const show = (event: Event) => {
            setParentId((event as CustomEvent<string>).detail);
            setLeader("");
            setName("");
            setOpen(true);
        };
        window.addEventListener(OPEN_TEAM_CREATION_EVENT, show);
        return () => window.removeEventListener(OPEN_TEAM_CREATION_EVENT, show);
    }, []);

    const create = useMutation({
        mutationFn: () => (parentId ? createTeamGroup(parentId, name.trim(), leader || undefined) : createTeam(name.trim())),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) }),
    });

    const submit = () => {
        if (!canCreate || create.isPending) return;
        create.mutate(undefined, {
            onSuccess: (team) => {
                setOpen(false);
                if (leader && leader !== userId && parentId) {
                    message.success("小组已创建，组长已加入");
                    navigate(`/teams/${encodeURIComponent(parentId)}/groups/${encodeURIComponent(team.id)}`);
                } else navigate(`/teams/${encodeURIComponent(team.id)}/members`);
            },
            onError: (error) => message.error(error.message),
        });
    };

    return (
        <AppModal
            centered
            title={"创建" + kind}
            width={480}
            open={open}
            afterOpenChange={(visible) => {
                if (visible) nameInput.current?.focus();
            }}
            onCancel={() => {
                if (!create.isPending) setOpen(false);
            }}
            onOk={submit}
            confirmLoading={create.isPending}
            okText={"创建" + kind}
            okButtonProps={{ disabled: !canCreate }}
            cancelButtonProps={{ disabled: create.isPending }}
        >
            <div className="grid gap-3">
                {parentId && parent ? (
                    <div className="flex items-center justify-between gap-2 rounded-[var(--r-lg)] bg-foreground/4 px-3.5 py-2.5 text-[var(--fs-ui)] inset-ring inset-ring-foreground/8">
                        <span className="text-muted-foreground">所属公司</span>
                        <span className="min-w-0 truncate font-medium text-foreground">{parent.name}</span>
                    </div>
                ) : null}
                <div className="grid gap-1.5">
                    <div className="flex items-center justify-between">
                        <label htmlFor={`${fieldId}-name`} className="text-[var(--fs-ui)] text-muted-foreground">
                            {kind}名称
                        </label>
                        <span className="text-[var(--fs-label)] text-muted-foreground tabular-nums">{name.trim().length}/80</span>
                    </div>
                    <Input
                        ref={nameInput}
                        id={`${fieldId}-name`}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        maxLength={80}
                        disabled={create.isPending}
                        placeholder={parentId ? "例如：第一剧组 / 后期剪辑组" : "例如：星河影视工作室"}
                        onPressEnter={submit}
                    />
                </div>
                {parentId && teams.isPending && <p role="status">正在读取公司信息…</p>}
                {parentId && teams.isSuccess && !parent && <Alert type="warning" title="你已无法在该公司创建小组" />}
                {parentId && teams.isError && <Alert type="error" title="读取公司信息失败" description={teams.error.message} action={<Button onClick={() => void teams.refetch()}>重试</Button>} />}
                {canAssign && (
                    <div className="grid gap-1.5">
                        <label htmlFor={fieldId + "-leader"} className="text-[var(--fs-ui)] text-muted-foreground">
                            组长
                        </label>
                        <Select
                            id={fieldId + "-leader"}
                            appearance="field"
                            className="w-full"
                            value={leader}
                            disabled={create.isPending}
                            loading={members.isPending}
                            onChange={setLeader}
                            options={[{ value: "", label: "我本人" }, ...(members.data ?? []).filter((item) => item.userId !== userId).map((item) => ({ value: item.userId, label: (item.displayName || item.username) + " @" + item.username }))]}
                        />
                        {members.isError && <Alert type="error" title={members.error.message} />}
                        {leader && <p className="m-0 text-[var(--fs-caption)] text-muted-foreground">指定他人后，你仍可管理小组，加入小组后才能访问组内画布。</p>}
                    </div>
                )}
            </div>
        </AppModal>
    );
}
