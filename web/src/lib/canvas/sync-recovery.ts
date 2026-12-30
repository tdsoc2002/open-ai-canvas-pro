import type { StateStorage } from "zustand/middleware";
import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import { sameCanvasContent } from "./canvas-content";

type CanvasRecoveryCopy = { project: CanvasProject; savedAt: string; cloudRevision?: number };

export async function readCanvasRecoveryCopies(storage: StateStorage, id: string): Promise<CanvasRecoveryCopy[]> {
    const raw = await storage.getItem(`yingce:canvas-unverified-recovery:${id}`);
    const copies: CanvasRecoveryCopy[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(copies) || copies.some((copy) => copy?.project?.id !== id || !Array.isArray(copy.project.nodes) || !Array.isArray(copy.project.connections) || typeof copy.savedAt !== "string")) {
        throw new Error("画布恢复记录无效，已保留原记录");
    }
    return copies;
}

// 调用方持有当前工作区的画布写锁。副本落盘前不能替换原稿或清理日志。
export async function saveCanvasRecoveryCopyLocked(storage: StateStorage, project: CanvasProject, cloudRevision?: number) {
    const copies = await readCanvasRecoveryCopies(storage, project.id);
    const existing = copies.find((copy) => sameCanvasContent(copy.project, project));
    if (existing) return existing.savedAt;
    const savedAt = new Date().toISOString();
    copies.push({ project, savedAt, cloudRevision });
    await storage.setItem(`yingce:canvas-unverified-recovery:${project.id}`, JSON.stringify(copies));
    return savedAt;
}

// Chromium 的 IndexedDB 也会把大段 JSON 存为外部 Blob，写入失败时可能只返回 UnknownError。
export function isCanvasStorageWriteError(error: unknown): error is Error {
    return error instanceof Error && (error.name === "QuotaExceededError" || error.message.includes("Failed to write blobs (IOError)"));
}

export class CanvasSyncPendingError extends Error {
    readonly retryable = true;
    constructor(message = "云端仍在处理，当前编辑可继续") {
        super(message);
        this.name = "CanvasSyncPendingError";
    }
}

// A deadline bounds the caller, not the transaction. Never unlock a writer or
// change its mutation identity while its network/storage outcome is unknown.
export function waitForCanvasSync<T>(operation: Promise<T>, timeoutMs = 15_000): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new CanvasSyncPendingError()), timeoutMs);
        operation.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

export function createSyncSingleFlight() {
    const pending = new Map<string, Promise<void>>();
    return (key: string, start: () => Promise<void>) => {
        const existing = pending.get(key);
        if (existing) return existing;
        const operation = Promise.resolve().then(start);
        pending.set(key, operation);
        const clear = () => {
            if (pending.get(key) === operation) pending.delete(key);
        };
        void operation.then(clear, clear);
        return operation;
    };
}

// Storage failure must not trap the recovery path. Keep displaced work in
// memory until it can be persisted or explicitly exported, isolated by account.
const recoveryCopies = new Map<string, Map<string, unknown>>();
export function rememberSyncRecovery(scope: string, key: string, value: unknown) {
    let copies = recoveryCopies.get(scope);
    if (!copies) {
        copies = new Map();
        recoveryCopies.set(scope, copies);
    }
    copies.set(key, value);
}
export function forgetSyncRecovery(scope: string, key: string) {
    recoveryCopies.get(scope)?.delete(key);
}
export function syncRecoveryCopies(scope: string) {
    return Object.fromEntries(recoveryCopies.get(scope) || []);
}
