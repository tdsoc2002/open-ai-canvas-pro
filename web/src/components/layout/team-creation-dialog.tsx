import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Input, type InputRef, type RefSelectProps } from "antd";
import { useNavigate } from "react-router";
import { Select } from "@/components/ui/base/select";
import { Check, UsersRound } from "@/components/ui/icons";
import { AppModal } from "@/components/ui/product/app-modal";
import { teamKeys } from "@/lib/team-query-keys";
import { createTeam, createTeamGroup, listTeams } from "@/services/api/teams";
import "./team-spaces.css";

const OPEN_TEAM_CREATION_EVENT = "teams:open-creation";

export function openTeamCreation(parentId = "") {
    window.dispatchEvent(new CustomEvent<string>(OPEN_TEAM_CREATION_EVENT, { detail: parentId }));
}

export function TeamCreationDialog({ userId }: { userId: string }) {
    const [open, setOpen] = useState(false);
    const [parentId, setParentId] = useState("");
    const [name, setName] = useState("");
    const nameInput = useRef<InputRef>(null);
    const locationSelect = useRef<RefSelectProps>(null);
    const fieldId = useId();
    const { message } = App.useApp();
    const queryClient = useQueryClient();
    const navigate = useNavigate();
    const teams = useQuery({ queryKey: teamKeys.list(userId), queryFn: ({ signal }) => listTeams(signal), enabled: open, staleTime: 15_000 });
    const owned = teams.data?.filter((team) => !team.parentId && team.role === "owner") ?? [];
    const canCreate = Boolean(name.trim()) && (!parentId || owned.some((team) => team.id === parentId));
    const title = parentId ? "创建小组" : "创建团队";

    useEffect(() => {
        const show = (event: Event) => {
            setParentId((event as CustomEvent<string>).detail);
            setName("");
            setOpen(true);
        };
        window.addEventListener(OPEN_TEAM_CREATION_EVENT, show);
        return () => window.removeEventListener(OPEN_TEAM_CREATION_EVENT, show);
    }, []);

    const create = useMutation({
        mutationFn: ({ parentId, name }: { parentId: string; name: string }) => (parentId ? createTeamGroup(parentId, name) : createTeam(name)),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) }),
    });

    const submit = () => {
        if (!canCreate || create.isPending) return;
        create.mutate(
            { parentId, name: name.trim() },
            {
                onSuccess: (team) => {
                    setOpen(false);
                    navigate(`/teams/${encodeURIComponent(team.id)}`);
                },
                onError: (error) => message.error(error.message),
            },
        );
    };

    return (
        <AppModal
            title={
                <span className="flex items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-[color:var(--brand,var(--foreground))]">
                        <UsersRound aria-hidden className="size-5" />
                    </span>
                    <span className="text-heading font-semibold">{title}</span>
                </span>
            }
            width={460}
            open={open}
            styles={{
                header: { marginBottom: "var(--space-2)", paddingInlineEnd: "var(--space-8)" },
                footer: { marginTop: "var(--space-5)", paddingTop: "var(--space-4)", borderTop: "var(--stroke-1) solid var(--user-border, var(--border))" },
            }}
            afterOpenChange={(visible) => {
                if (!visible) return;
                const firstField = parentId || (teams.isSuccess && owned.length === 0) ? nameInput : locationSelect;
                firstField.current?.focus();
            }}
            onCancel={() => {
                if (!create.isPending) setOpen(false);
            }}
            onOk={submit}
            confirmLoading={create.isPending}
            okText={title}
            okButtonProps={{ disabled: !canCreate, size: "large" }}
            cancelButtonProps={{ disabled: create.isPending, size: "large" }}
        >
            <div className="grid gap-4">
                <p className="text-sm text-muted-foreground">{parentId ? "可邀请公司成员，额度和素材库独立。" : "创建后可邀请成员并添加小组。"}</p>
                <div className="grid gap-2">
                    <label htmlFor={`${fieldId}-parent`} className="text-sm font-medium">
                        创建位置
                    </label>
                    <Select
                        ref={locationSelect}
                        id={`${fieldId}-parent`}
                        className="team-creation-control"
                        classNames={{ popup: { root: "team-creation-location-popup" } }}
                        menuItemSelectedIcon={<Check aria-hidden className="size-4" />}
                        size="large"
                        appearance="field"
                        value={parentId}
                        loading={teams.isPending}
                        disabled={create.isPending}
                        onChange={setParentId}
                        options={[{ value: "", label: "独立团队" }, ...owned.map((team) => ({ value: team.id, label: `在「${team.name}」下创建小组` }))]}
                    />
                    {teams.isError ? <Alert type="error" title="读取团队列表失败" description={teams.error.message} action={<Button onClick={() => void teams.refetch()}>重试</Button>} /> : null}
                </div>
                <div className="grid gap-2">
                    <label htmlFor={`${fieldId}-name`} className="text-sm font-medium">
                        {parentId ? "小组名称" : "团队名称"}
                    </label>
                    <Input
                        ref={nameInput}
                        id={`${fieldId}-name`}
                        className="team-creation-control"
                        size="large"
                        variant="filled"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        maxLength={80}
                        disabled={create.isPending}
                        placeholder={parentId ? "例如：剪辑组" : "例如：星河工作室"}
                        onPressEnter={submit}
                    />
                </div>
            </div>
        </AppModal>
    );
}
