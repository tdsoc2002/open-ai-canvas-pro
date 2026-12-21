import { getActiveUserScope } from "@/lib/user-scope";
import type { GenerationTask } from "@/services/api/task-center";

type ActiveEntry = { scope: string; seenAt: number; firstSeenAt: number; updatedAt: number };

const activeTasks = new Map<string, ActiveEntry>();
const recentTerminals = new Map<string, { scope: string; updatedAt: number; announced: boolean }>();
const listeners = new Set<(task: GenerationTask) => void>();
const MAX_RECENT_TERMINALS = 500;

/**
 * 所有读到任务状态的地方（创建、详情、列表、订阅）都汇到这里。只有本标签页见过排队/运行中的任务
 * 变成成功才算「刚完成」，每个任务只通知一次；打开历史列表时已经结束的任务不会补发提醒。
 */
export function observeGenerationTaskStatus(task: GenerationTask | undefined | null) {
    if (!task?.id) return false;
    const now = Date.now();
    const scope = getActiveUserScope();
    const updatedAt = Date.parse(task.updatedAt);
    const entry = activeTasks.get(task.id);
    const last = recentTerminals.get(task.id);
    // 重试与恢复沿用原 ID。上轮的列表可能在新一轮入队后才返回，旧进度也可能晚于结算到达。
    if (entry?.scope === scope && entry.updatedAt > updatedAt) return false;
    if (last?.scope === scope && last.updatedAt >= updatedAt) return false;
    if (task.status === "queued" || task.status === "running") {
        activeTasks.set(task.id, { scope, updatedAt, seenAt: now, firstSeenAt: entry?.scope === scope ? entry.firstSeenAt : now });
        return false;
    }
    if (!entry || entry.scope !== scope) return false;
    activeTasks.delete(task.id);
    const announced = last?.scope === scope && last.announced;
    recentTerminals.set(task.id, { scope, updatedAt, announced: announced || task.status === "succeeded" });
    if (recentTerminals.size > MAX_RECENT_TERMINALS) recentTerminals.delete(recentTerminals.keys().next().value as string);
    if (task.status === "succeeded" && !announced) {
        for (const listener of listeners) listener(task);
    }
    return true;
}

export function observeGenerationTaskStatuses(tasks: readonly GenerationTask[]) {
    // 结算、退款都改变余额。同一批只刷新一次，不能在第一条终态时停止跟踪其余任务。
    let settled = false;
    for (const task of tasks) {
        if (observeGenerationTaskStatus(task)) settled = true;
    }
    if (settled && typeof window !== "undefined") window.dispatchEvent(new CustomEvent("wallet:updated"));
}

export function subscribeGenerationTaskSuccess(listener: (task: GenerationTask) => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * 离开画布等页面后，页面自己的轮询会停止，但任务仍在后端运行。返回一段时间没人刷新过的运行中任务，
 * 由全局提醒继续低频查询；超过最长等待时间的任务不再跟踪。
 */
export function staleActiveGenerationTaskIds(staleMs: number, maxAgeMs: number, limit: number) {
    const now = Date.now();
    const scope = getActiveUserScope();
    const ids: string[] = [];
    for (const [id, entry] of activeTasks) {
        if (entry.scope !== scope || now - entry.firstSeenAt > maxAgeMs) {
            activeTasks.delete(id);
            continue;
        }
        if (now - entry.seenAt >= staleMs) ids.push(id);
        if (ids.length >= limit) break;
    }
    return ids;
}

export function forgetGenerationTask(id: string) {
    activeTasks.delete(id);
}
