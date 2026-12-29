import { getActiveUserScope } from "@/lib/user-scope";
import { workspaceApiPath } from "@/lib/workspace-routes";
import { ApiError, http } from "./request";

export type TransferReply<T> = T | { transferId: string; downloadedBytes?: number; uploadReadBytes?: number };

// 仅保存作业 ID 和请求指纹，刷新后重入同一操作可以接着查询。签名 URL 不落盘。
export async function runMediaTransfer<T extends object>(kind: "admin" | "resources" | "preview", identity: string, start: () => Promise<TransferReply<T>>, signal?: AbortSignal): Promise<T> {
    const user = getActiveUserScope();
    const path = kind === "admin" ? "/admin/media-transfers" : "/resources/transfers";
    const scope = workspaceApiPath(path);
    const checkScope = () => {
        if (user !== getActiveUserScope() || scope !== workspaceApiPath(path)) throw new DOMException("工作空间已切换", "AbortError");
        signal?.throwIfAborted();
    };
    let key: string | undefined;
    let previous: string | null = null;
    if (kind !== "preview" && globalThis.crypto?.subtle && typeof window !== "undefined") {
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([user, scope, identity])));
        try {
            key = "media-transfer:" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
            previous = sessionStorage.getItem(key);
        } catch {
            key = undefined;
        }
    }
    const remember = (id?: string) => {
        if (!key) return;
        try {
            if (id) sessionStorage.setItem(key, id);
            else sessionStorage.removeItem(key);
        } catch {
            key = undefined;
        }
    };
    checkScope();
    const initial = previous ? { transferId: previous } : await start();
    checkScope();
    if (!("transferId" in initial)) return initial;
    const id = String(initial.transferId);
    const url = path + "/" + encodeURIComponent(id);
    const headers = { "X-Canvas-Expected-User": user };
    remember(id);
    try {
        for (;;) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            checkScope();
            const reply = await http.get<TransferReply<T>>(url, { signal, headers });
            checkScope();
            if ("transferId" in reply) continue;
            remember();
            return reply;
        }
    } catch (error) {
        if (signal?.aborted && user === getActiveUserScope() && scope === workspaceApiPath(path) && kind === "resources") {
            remember();
            void http.delete(url, { headers, timeout: 5000 }).catch(() => console.warn("传输取消未确认"));
        } else if (error instanceof ApiError && error.status !== undefined) {
            remember();
        }
        throw error;
    }
}
