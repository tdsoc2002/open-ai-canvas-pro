import { afterEach, beforeEach, expect, test } from "bun:test";
import { apiClient } from "../src/services/api/request";
import {
    createGenerationTaskSubscriptionService,
    isGenerationTaskTerminalError,
    listGenerationTaskPage,
    queryGenerationTask,
    recoverGenerationTaskMedia,
    retryGenerationTask,
    subscribeGenerationTasks,
    waitForGenerationTask,
    type GenerationTask,
} from "../src/services/api/task-center";
import { staleActiveGenerationTaskIds, subscribeGenerationTaskSuccess } from "../src/services/generation-completion-tracker";

const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;
const originalAdapter = apiClient.defaults.adapter;
const running: GenerationTask = {
    id: "existing-task",
    type: "canvas_video",
    status: "running",
    prompt: "fixture",
    attempts: 1,
    createdAt: "2026-10-15",
    updatedAt: "2026-10-15",
};
const terminal: GenerationTask = { ...running, status: "succeeded" };
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: Object.assign(new EventTarget(), {
            setTimeout,
            clearTimeout,
            localStorage: { getItem: () => "fixture" },
        }),
    });
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    apiClient.defaults.adapter = originalAdapter;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else
        Object.defineProperty(globalThis, "window", {
            configurable: true,
            value: originalWindow,
        });
});

for (const [action, restart] of [
    ["retry", retryGenerationTask],
    ["recover-media", recoverGenerationTaskMedia],
] as const) {
    test(`${action} 的新一轮不受迟到的旧失败和运行中快照影响`, async () => {
        const id = "late-" + action;
        const stale = Promise.withResolvers<void>();
        const old = { ...running, id, status: "failed", updatedAt: "2026-10-15T00:00:01Z" };
        const queued = { ...running, id, status: "queued", updatedAt: "2026-10-15T00:00:02Z" };
        const success = { ...terminal, id, updatedAt: "2026-10-15T00:00:03Z" };
        let wallet = 0;
        let completed = 0;
        window.addEventListener("wallet:updated", () => wallet++);
        const stop = subscribeGenerationTaskSuccess((task) => {
            if (task.id === id) completed++;
        });
        apiClient.defaults.adapter = async (config) => {
            if (config.url === "/tasks") await stale.promise;
            const data = config.url === "/tasks" ? { tasks: [old] } : config.method === "post" ? queued : success;
            return { config, status: 200, statusText: "", headers: {}, data: { code: 0, data, msg: "ok" } };
        };
        try {
            const previous = listGenerationTaskPage({ limit: 20, activeOnly: false });
            await restart(id);
            stale.resolve();
            await previous;
            expect(wallet).toBe(1);
            await queryGenerationTask(id);
            old.status = "running";
            await listGenerationTaskPage({ limit: 20, activeOnly: false });
            expect(staleActiveGenerationTaskIds(0, 60000, 500)).not.toContain(id);
            await queryGenerationTask(id);
            expect([wallet, completed]).toEqual([2, 1]);
        } finally {
            stop();
        }
    });

    test(`${action} 让原订阅和新订阅都收到同一 ID 的新结果`, async () => {
        const id = "subscribe-" + action;
        const finish = Promise.withResolvers<void>();
        let restarted = false;
        apiClient.defaults.adapter = async (config) => {
            if (config.method === "post") restarted = true;
            else if (restarted) await finish.promise;
            const data = { ...running, id, status: !restarted ? "failed" : config.method === "post" ? "queued" : "succeeded", updatedAt: !restarted ? "2026-10-15T00:00:01Z" : config.method === "post" ? "2026-10-15T00:00:02Z" : "2026-10-15T00:00:03Z" };
            return { config, status: 200, statusText: "", headers: {}, data: { code: 0, data, msg: "ok" } };
        };
        const first: string[] = [];
        const second: string[] = [];
        const stop = subscribeGenerationTasks([id], (task) => first.push(task.status));
        let leave: (() => void) | undefined;
        try {
            await tick();
            expect(first).toEqual(["failed"]);
            await restart(id);
            leave = subscribeGenerationTasks([id], (task) => second.push(task.status));
            finish.resolve();
            await tick();
            expect(first).toEqual(["failed", "queued", "succeeded"]);
            expect(second).toEqual(["queued", "succeeded"]);
        } finally {
            leave?.();
            stop();
        }
    });
}

test("text reconnect queries the same task with the last event sequence and deduplicates replay", async () => {
    const urls: string[] = [];
    const texts: string[] = [];
    const queries: string[] = [];
    apiClient.defaults.adapter = async (config) => {
        expect(config.method).toBe("get");
        queries.push(String(config.url));
        return {
            config,
            status: 200,
            statusText: "",
            headers: {},
            data: { code: 0, data: terminal, msg: "ok" },
        };
    };
    globalThis.fetch = (async (url: string | URL | Request) => {
        urls.push(String(url));
        const frames =
            urls.length === 1
                ? 'id: 1\nevent: delta\ndata: {"sequence":1,"content":"hello"}\n\n'
                : 'id: 1\nevent: delta\ndata: {"sequence":1,"content":"hello"}\n\nid: 2\nevent: delta\ndata: {"sequence":2,"content":" world"}\n\nevent: terminal\ndata: {"finalText":"hello world"}\n\n';
        return new Response(frames, {
            headers: { "content-type": "text/event-stream" },
        });
    }) as typeof fetch;
    const result = await waitForGenerationTask(running.id, {
        initialTask: running,
        useTextEvents: true,
        intervalMs: 1,
        timeoutMs: 1000,
        onTextDelta: (text) => texts.push(text),
    });
    expect(result.id).toBe(running.id);
    expect(urls).toEqual(["/api/tasks/existing-task/text-events", "/api/tasks/existing-task/text-events?after=1"]);
    expect(texts).toEqual(["hello", "hello world"]);
    expect(queries).toEqual(["/tasks/existing-task"]);
});

test("polling stops after five network failures but can resume the original task without creation", async () => {
    let offline = true;
    let queries = 0;
    apiClient.defaults.adapter = async (config) => {
        expect(config.method).toBe("get");
        expect(config.url).toBe("/tasks/existing-task");
        queries += 1;
        if (offline) throw new Error("offline fixture");
        return {
            config,
            status: 200,
            statusText: "",
            headers: {},
            data: { code: 0, data: terminal, msg: "ok" },
        };
    };
    await expect(
        waitForGenerationTask(running.id, {
            initialTask: running,
            intervalMs: 1,
            timeoutMs: 1000,
        }),
    ).rejects.toThrow("offline fixture");
    expect(queries).toBe(5);
    offline = false;
    expect(
        (
            await waitForGenerationTask(running.id, {
                initialTask: running,
                intervalMs: 1,
                timeoutMs: 1000,
            })
        ).status,
    ).toBe("succeeded");
    expect(queries).toBe(6);
});

test("only a backend failure is a terminal task error; polling interruptions are not", async () => {
    let failed = false;
    apiClient.defaults.adapter = async (config) => {
        if (!failed) throw new Error("Network Error");
        return { config, status: 200, statusText: "", headers: {}, data: { code: 0, data: { ...running, status: "failed", error: "上游拒绝本次请求" }, msg: "ok" } };
    };
    const interrupted = await waitForGenerationTask(running.id, { initialTask: running, intervalMs: 1, timeoutMs: 1000 }).catch((error: unknown) => error);
    expect(interrupted).toBeInstanceOf(Error);
    expect(isGenerationTaskTerminalError(interrupted)).toBe(false);

    failed = true;
    const terminal = await waitForGenerationTask(running.id, { initialTask: running, intervalMs: 1, timeoutMs: 1000 }).catch((error: unknown) => error);
    expect(isGenerationTaskTerminalError(terminal)).toBe(true);
    if (isGenerationTaskTerminalError(terminal)) expect(terminal.task).toMatchObject({ id: running.id, status: "failed" });
});

test("a failed observer restarts for an existing subscriber when network returns", async () => {
    let offline = true;
    let queries = 0;
    const seen: string[] = [];
    const service = createGenerationTaskSubscriptionService({
        async queryTask(id) {
            expect(id).toBe(running.id);
            queries += 1;
            if (offline) throw new Error("offline fixture");
            return terminal;
        },
        async waitTask() {
            throw new Error("terminal task must not be polled");
        },
    });
    const previousWarn = console.warn;
    console.warn = () => undefined;
    try {
        const unsubscribe = service.subscribe([running.id], (task) => seen.push(task.status));
        await tick();
        offline = false;
        window.dispatchEvent(new Event("online"));
        await tick();
        expect(queries).toBe(2);
        expect(seen).toEqual(["succeeded"]);
        const unsubscribeAgain = service.subscribe([running.id], (task) => seen.push(task.status));
        await tick();
        expect(queries).toBe(2);
        expect(seen).toEqual(["succeeded", "succeeded"]);
        unsubscribe();
        unsubscribeAgain();
    } finally {
        console.warn = previousWarn;
    }
});

test("last subscriber aborts observation and reopening resumes the same task", async () => {
    const signals: AbortSignal[] = [];
    const ids: string[] = [];
    const service = createGenerationTaskSubscriptionService({
        async queryTask(id) {
            ids.push(id);
            return running;
        },
        async waitTask(_id, options) {
            const signal = options!.signal!;
            signals.push(signal);
            return new Promise<GenerationTask>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
        },
    });
    const first = service.subscribe([running.id], () => {});
    const second = service.subscribe([running.id], () => {});
    await tick();
    expect(ids).toEqual([running.id]);
    first();
    expect(signals[0].aborted).toBe(false);
    second();
    expect(signals[0].aborted).toBe(true);
    const reopened = service.subscribe([running.id], () => {});
    await tick();
    expect(ids).toEqual([running.id, running.id]);
    expect(signals[1].aborted).toBe(false);
    reopened();
    expect(signals[1].aborted).toBe(true);
});
