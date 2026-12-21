import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";
import type { GenerationTask } from "@/services/api/task-center";

installAdminDom("https://user.example.test/tasks");
globalThis.CustomEvent = window.CustomEvent;
Reflect.deleteProperty(Element.prototype, "animate");

const storage = { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} };
mock.module("@/lib/localforage-storage", () => ({ localForageStorage: storage, localForageStorageForScope: () => storage }));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { App, ConfigProvider } = await import("antd");
const { apiClient } = await import("@/services/api/request");
const { useCanvasStore } = await import("@/stores/canvas/use-canvas-store");
const { useConfigStore, createModelChannel, encodeChannelModel } = await import("@/stores/use-config-store");
const { defaultModelCapabilityConfig } = await import("@/lib/model-capabilities");
const { default: TasksPage } = await import("@/pages/tasks");
const { translate } = await import("@/i18n");

const task: GenerationTask = {
    id: "task-1",
    type: "canvas_text",
    projectId: "board-a",
    prompt: "片段摘录",
    status: "running",
    attempts: 1,
    createdAt: "2026-01-01T10:12:00Z",
    updatedAt: "2026-01-01T10:12:01Z",
};
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let request: ReturnType<typeof spyOn<typeof apiClient, "request">>;
let rows: GenerationTask[];

async function render(tasks: GenerationTask[], grouped = false) {
    rows = tasks;
    localStorage.setItem("task-center-view.anon", grouped ? "list" : "grid");
    localStorage.setItem("task-center-group.anon", grouped ? "1" : "0");
    request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data: unknown;
        if (config.url === "/tasks" && config.method === "get") data = { tasks: rows };
        else if (config.url === "/tasks" && config.method === "post") data = { ...task, type: config.data.type, prompt: config.data.prompt, status: "queued" };
        else if (config.url === "/tasks/task-1") data = { ...rows[0], resultJson: rows[0]?.status === "succeeded" ? JSON.stringify({ text: "生成完成后的真实正文" }) : undefined };
        else if (config.url === "/tasks/task-1/retry" && config.method === "post") data = { ...rows[0], status: "queued" };
        else throw new Error("Unexpected request " + config.url);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
        root.render(
            <MemoryRouter>
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <TasksPage />
                    </App>
                </ConfigProvider>
            </MemoryRouter>,
        ),
    );
}

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    request.mockRestore();
});

test("同名画布的任务各自分组，批量重试不会混入其他画布", async () => {
    const first = useCanvasStore.getState().createProject("同名画布");
    const second = useCanvasStore.getState().createProject("同名画布");
    await render(
        [
            { ...task, status: "failed", projectId: first },
            { ...task, status: "failed", id: "task-2", projectId: second },
        ],
        true,
    );
    expect(host.querySelectorAll(".task-center-row")).toHaveLength(2);
    expect(host.querySelectorAll(".task-center-group")).toHaveLength(2);
    await act(async () => host.querySelector<HTMLButtonElement>(".task-center-group-retry")!.click());
    expect(request.mock.calls.map(([config]) => config.url).filter((url) => url?.startsWith("/tasks/"))).toEqual(["/tasks/task-1", "/tasks/task-1/retry"]);
    expect(host.querySelectorAll(".task-center-row")).toHaveLength(1);
    expect(host.querySelector(".task-center-group-summary")?.textContent).toContain(translate("library.tasks.group.active", { count: 1 }));
});

test("审核拒绝的任务计入失败数量，不能按原输入重复提交", async () => {
    await render([{ ...task, status: "failed", errorCode: "sensitive_words_detected" }], true);
    expect(host.querySelector(".task-center-group-retry")).toBeNull();
    expect(host.querySelector(".task-center-group-summary")?.textContent).toContain(translate("library.tasks.group.failed", { count: 1 }));
});

test("提交或费用待核对、取消待确认和无法恢复的保存任务不进入批量重试", async () => {
    await render(
        [
            { ...task, id: "unknown", status: "failed", stage: "submission_unknown" },
            { ...task, id: "pending-bill", status: "failed", billing: { status: "uncertain", amountMicrocredits: 20, reservedMicrocredits: 20, refundedMicrocredits: 0 } },
            { ...task, id: "pending-cancel", status: "cancelled", providerCancelStatus: "requested" },
            { ...task, id: "partial", status: "failed", mediaStage: "partial" },
        ],
        true,
    );
    expect(host.querySelectorAll(".task-center-row")).toHaveLength(4);
    expect(host.querySelectorAll(".task-center-group-retry").length).toBe(0);
    expect(host.querySelectorAll(`button[aria-label="${translate("library.tasks.row.retryTask")}"]`).length).toBe(0);
    expect(host.textContent).not.toContain("submission_unknown");
});

test("提交待核对的任务在网格和详情均不显示重试，不显示原始状态码", async () => {
    await render([{ ...task, status: "failed", stage: "submission_unknown" }]);
    expect(host.querySelectorAll(".history-media-error button").length).toBe(0);
    expect(host.textContent).not.toContain("submission_unknown");
    await act(async () => host.querySelector<HTMLButtonElement>(".history-media-open")!.click());
    expect(document.querySelector(".task-detail")?.textContent).not.toContain(translate("library.tasks.row.retryTask"));
});

test("重试前发现服务端已经完成，保留已成功的结果且不再提交", async () => {
    await render([{ ...task, status: "failed" }]);
    rows = [{ ...task, status: "succeeded", updatedAt: "2026-01-01T10:12:03Z" }];
    await act(async () => host.querySelector<HTMLButtonElement>(".history-media-error button")!.click());
    expect(request.mock.calls.some(([config]) => config.method === "post")).toBe(false);
    expect(host.querySelector(".history-media-open")).not.toBeNull();
    expect(host.querySelector(".history-media-error")).toBeNull();
});

test("详情跟随列表轮询从进行中切换到终态，显示完整正文", async () => {
    await render([task]);
    await act(async () => host.querySelector<HTMLButtonElement>(".history-media-open")!.click());
    expect(document.querySelector(".task-detail")?.getAttribute("data-tone")).toBe("running");
    rows = [{ ...task, status: "succeeded", updatedAt: "2026-01-01T10:12:03Z" }];
    await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(host.querySelector(".history-media-progress")).toBeNull();
    expect(document.querySelector(".task-detail")?.getAttribute("data-tone")).toBe("success");
    expect(document.querySelector(".task-detail")?.textContent).toContain("生成完成后的真实正文");
});

test("任务轮询发现退款、取消或结算只刷新一次余额，打开旧记录不会重复刷新", async () => {
    const refresh = mock(() => {});
    window.addEventListener("wallet:updated", refresh);
    try {
        const tasks = ["failed", "cancelled", "succeeded"].map((id) => ({ ...task, id }));
        await render([...tasks, { ...task, id: "older", status: "failed" }]);
        expect(refresh).not.toHaveBeenCalled();
        rows = tasks.map((item) => ({ ...item, status: item.id as GenerationTask["status"], updatedAt: "2026-01-01T10:12:03Z" }));
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
        });
        expect(refresh).toHaveBeenCalledTimes(1);
        await act(async () => {
            document.dispatchEvent(new Event("visibilitychange"));
        });
        expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
        window.removeEventListener("wallet:updated", refresh);
    }
});

test("新建任务缺少指令时显示表单错误，补全后只提交一次", async () => {
    await render([]);
    await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(translate("library.tasks.page.newTask")))!.click());
    await act(async () => document.querySelector<HTMLButtonElement>("[role=dialog] .ant-modal-footer .ant-btn-primary")!.click());
    await act(async () => {
        await Bun.sleep(20);
    });
    expect(document.querySelectorAll("[role=dialog] .ant-form-item-has-error")).toHaveLength(1);
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(translate("library.tasks.create.promptRequired"));
    expect(request.mock.calls.some(([config]) => config.method === "post")).toBe(false);
    const operation = document.querySelector<HTMLInputElement>('[role=dialog] [role="combobox"]')!;
    await act(async () => {
        operation.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((node) => node.textContent?.trim() === "结果版本对比")!.click());
    const prompt = document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt, "比较两个版本");
        prompt.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>("[role=dialog] .ant-modal-footer .ant-btn-primary")!.click());
    const posts = request.mock.calls.filter(([config]) => config.method === "post");
    expect(posts).toHaveLength(1);
    expect(posts[0][0].data).toMatchObject({ operation: "compare_versions", prompt: "比较两个版本" });
    expect(host.querySelector(".history-media-progress"), document.querySelector(".ant-message-notice")?.textContent ?? "未收到任务反馈").not.toBeNull();
});

test("文生视频按所选视频模型适配分辨率，不提交不支持的音频、水印和图片参数", async () => {
    const original = useConfigStore.getState().config;
    const capabilityConfig = defaultModelCapabilityConfig("newapi");
    capabilityConfig.video = {
        ...capabilityConfig.video!,
        resolutions: ["720p"],
        defaultResolution: "720p",
        generateAudio: { supported: false, default: false },
        watermark: { supported: false, default: false },
    };
    const channel = createModelChannel({
        id: "chosen",
        scope: "system",
        interfaceType: "newapi",
        baseUrl: "https://video.example.test",
        apiKey: "test-only",
        models: ["video"],
        modelCosts: [{ model: "video", capability: "video", capabilityConfig, billingMode: "fixed_request", unitPriceMicrocredits: 1 }],
    });
    const videoModel = encodeChannelModel(channel.id, "video");
    const timers = spyOn(window, "setTimeout");
    useConfigStore.setState({ config: { ...original, channels: [{ ...channel, id: "other" }, channel], videoModel, vquality: "720", videoGenerateAudio: "true", videoWatermark: "false" } });
    try {
        await render([]);
        expect(timers.mock.calls.some(([, delay]) => delay === 60_000)).toBeTrue();
        await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(translate("library.tasks.page.newTask")))!.click());
        const prompt = document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(prompt, "湖畔日出");
            prompt.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => document.querySelector<HTMLButtonElement>("[role=dialog] .ant-modal-footer .ant-btn-primary")!.click());
        const posts = request.mock.calls.filter(([config]) => config.method === "post");
        expect(posts, document.querySelector(".ant-message-notice")?.textContent ?? "未提交视频").toHaveLength(1);
        const input = posts[0][0].data.input;
        expect(input).toMatchObject({ mode: "video", config: { channelId: "chosen", vquality: "720p" } });
        expect(input.config.videoGenerateAudio).toBeUndefined();
        expect(input.config.videoWatermark).toBeUndefined();
        expect(input.config.imageParameters).toBeUndefined();
        expect(timers.mock.calls.some(([, delay]) => delay === 10_000)).toBeTrue();
    } finally {
        timers.mockRestore();
        await act(async () => useConfigStore.setState({ config: original }));
    }
});
