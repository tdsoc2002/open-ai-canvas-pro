import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { teamKeys } from "@/lib/team-query-keys";
import { ApiError } from "@/services/api/request";
import { listMyTeamInvitations, respondTeamInvitation, type TeamInvitation } from "@/services/api/teams";
import { useUserStore } from "@/stores/use-user-store";

export const OPEN_INVITATIONS_EVENT = "teams:open-invitations";
export function openTeamInvitations() {
    window.dispatchEvent(new Event(OPEN_INVITATIONS_EVENT));
}

export function useTeamInvitations(userId: string, enabled: boolean) {
    const [acceptedInvitation, setAcceptedInvitation] = useState<TeamInvitation>();
    const queryClient = useQueryClient();
    const { message } = App.useApp();
    const invitations = useQuery({
        queryKey: teamKeys.invitations(userId),
        queryFn: ({ signal }) => listMyTeamInvitations(signal),
        enabled,
        staleTime: 15_000,
        refetchOnWindowFocus: true,
        retry: false,
        refetchInterval: () => (document.visibilityState === "visible" ? 60_000 : false),
    });
    useEffect(() => {
        if (!enabled || !(invitations.error instanceof ApiError) || invitations.error.reason !== "team_feature_disabled") return;
        const session = useUserStore.getState();
        if (session.user?.id === userId) session.setFeatures({ ...session.features, teamsEnabled: false });
    }, [enabled, invitations.error, userId]);
    const respond = useMutation({
        mutationFn: ({ id, action }: { id: string; action: "accept" | "reject" }) => respondTeamInvitation(id, action),
        onSuccess: async (invitation) => {
            if (invitation.status === "accepted") setAcceptedInvitation(invitation);
            queryClient.setQueryData<TeamInvitation[]>(teamKeys.invitations(userId), (current) => current?.filter((pending) => pending.id !== invitation.id));
            await queryClient.invalidateQueries({ queryKey: teamKeys.all(userId) });
            message.success(invitation.status === "accepted" ? "已加入「" + invitation.teamName + "」" : "邀请已处理");
        },
        onError: (error) => message.error(error.message),
    });
    return { invitations, acceptedInvitation, respond };
}
