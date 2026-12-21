import { useQuery } from "@tanstack/react-query";

import { accountFileStorageUsageQueryKey } from "@/lib/account-storage-usage";
import { getAccountFileStorageUsage } from "@/services/api/resources";

export function useAccountFileStorageUsage(enabled = true) {
    return useQuery({
        queryKey: accountFileStorageUsageQueryKey,
        queryFn: getAccountFileStorageUsage,
        enabled,
        staleTime: 30_000,
        refetchInterval: (query) => (query.state.data?.reservedBytes ? 5_000 : false),
        refetchOnMount: "always",
    });
}
