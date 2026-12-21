import { useQuery } from "@tanstack/react-query";

import { getMyFeedbacks } from "@/services/api/feedback";

export function useFeedbackInbox(userId: string | undefined, enabled = true) {
    const { data, error, isFetching, refetch } = useQuery({
        queryKey: ["feedbacks", "my", userId],
        queryFn: ({ signal }) => getMyFeedbacks(signal),
        enabled: Boolean(userId) && enabled,
        staleTime: 0,
    });
    const feedbacks = data ?? [];
    return {
        activeFeedbacks: feedbacks.filter((item) => !item.archived),
        archivedFeedbacks: feedbacks.filter((item) => item.archived),
        total: feedbacks.length,
        loading: isFetching,
        error,
        refresh: refetch,
    };
}
