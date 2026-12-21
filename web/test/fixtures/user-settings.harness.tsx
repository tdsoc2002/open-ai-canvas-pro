import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("https://workspace.example.test/settings");
Reflect.deleteProperty(Element.prototype, "animate");

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { apiClient } = await import("@/services/api/request");
const { useUserStore } = await import("@/stores/use-user-store");
const { FeedbackInboxPane } = await import("@/pages/settings/feedback-inbox-pane");
const { FeedbackModal } = await import("@/components/feedback/feedback-modal");
const { default: AgentMemoryPane } = await import("@/pages/settings/agent-memory-pane");
const { ProfilePane } = await import("@/pages/settings/profile-pane");
const { MemoryRouter } = await import("react-router");

const original = useUserStore.getState();
const adapter = apiClient.defaults.adapter;
const user = { id: "first", username: "viewer", displayName: "测试成员", role: "user" as const, status: "active" as const };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: InstanceType<typeof QueryClient>;

beforeEach(() => {
    useUserStore.setState({ user });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});

afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
    apiClient.defaults.adapter = adapter;
    useUserStore.setState(original, true);
});

const settle = () =>
    act(async () => {
        await Bun.sleep(25);
    });
const button = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.replace(/\s/g, "") === label)!;

async function waitForText(read: () => string | null | undefined, value: string) {
    const deadline = Date.now() + 1500;
    while (!read()?.includes(value) && Date.now() < deadline) await settle();
    expect(read()).toContain(value);
}

async function renderSettings(pane: ReactNode) {
    await act(async () =>
        root.render(
            <MemoryRouter>
                <QueryClientProvider client={client}>
                    <ConfigProvider theme={{ token: { motion: false } }}>
                        <App>{pane}</App>
                    </ConfigProvider>
                </QueryClientProvider>
            </MemoryRouter>,
        ),
    );
    await settle();
}

test("个人资料中消费日报读取失败不展示未开启，重试恢复真实状态并支持取消订阅", async () => {
    let reads = 0;
    const writes: unknown[] = [];
    apiClient.defaults.adapter = async (config) => {
        const respond = (data: unknown) => ({ data: { code: 0, data }, config, headers: {}, status: 200, statusText: "OK" });
        if (config.url === "/auth/profile") return respond({ user, hasPassword: true, emailEnabled: true, linuxdoEnabled: false });
        if (config.url !== "/auth/notification-settings") throw new Error("unexpected " + config.url);
        if (config.method === "get" && ++reads === 1) throw new Error("消费日报暂不可用");
        if (config.method === "put") writes.push(JSON.parse(config.data));
        return respond({ settings: { email: "test@example.invalid", emailAvailable: true, consumptionReportEnabled: !writes.length } });
    };

    const report = () => host.querySelector<HTMLElement>('[aria-labelledby="profile-report-title"]')!;
    await renderSettings(<ProfilePane />);
    await settle();
    expect(report().textContent).toContain("消费日报暂不可用");
    expect(report().textContent).not.toContain("未开启");
    await act(async () => report().querySelector("button")!.click());
    await settle();
    expect(report().textContent).toContain("test@example.invalid");
    await act(async () => report().querySelector<HTMLElement>('[role="switch"]')!.click());
    await settle();
    expect(writes).toEqual([{ consumptionReportEnabled: false }]);
    expect(report().textContent).toContain("未开启");
});

for (const mode of ["设置页", "反馈弹窗"]) {
    test(mode + "读取失败明确报错，重试恢复并隔离切换账号后的内容", async () => {
        let fail = true;
        let submitted = "";
        apiClient.defaults.adapter = async (config) => {
            const isSubmit = config.url === "/feedbacks";
            if (config.url !== "/feedbacks/my" && !isSubmit) throw new Error("unexpected " + config.url);
            if (fail) throw new Error("反馈记录暂不可用");
            if (isSubmit) submitted = JSON.parse(config.data).title;
            const id = useUserStore.getState().user!.id;
            const item = { id, type: "bug", status: "pending", title: submitted || id + " 的问题", content: "反馈内容", userId: id, createdAt: "2026-12-01T00:00:00Z" };
            return { data: { code: 0, data: isSubmit ? item : [item] }, status: 200, statusText: "OK", config, headers: {} };
        };

        await renderSettings(mode === "设置页" ? <FeedbackInboxPane /> : <FeedbackModal open initialTab="inbox" onClose={() => {}} />);
        expect(document.body.textContent).toContain("反馈记录暂不可用");
        expect(document.body.textContent).not.toContain("暂无提交记录");
        expect(document.body.textContent).not.toContain("暂无任何反馈记录");
        fail = false;
        await act(async () => button("刷新").click());
        await settle();
        expect(document.body.textContent).toContain("first 的问题");
        expect(document.body.textContent).not.toContain("反馈记录暂不可用");
        await act(async () => useUserStore.setState({ user: { ...user, id: "second" } }));
        await settle();
        expect(document.body.textContent).not.toContain("first 的问题");
        expect(document.body.textContent).toContain("second 的问题");
        if (mode === "设置页") {
            await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("新建反馈"))!.click());
            const input = document.querySelector<HTMLTextAreaElement>(".feedback-form textarea")!;
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "新的反馈问题");
                input.dispatchEvent(new Event("input", { bubbles: true }));
            });
            await act(async () => {
                document.querySelector(".feedback-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            });
            await settle();
            expect(document.querySelector(".feedback-shell")?.textContent).toContain("新的反馈问题");
            expect(host.textContent).toContain("新的反馈问题");
        }
    });
}

test("长期记忆正文可读时，待确认请求失败提供重试且成功采纳后清空旧建议", async () => {
    const doc = { mode: "review", capacity: 5000, revision: 1, pendingCount: 1, charCount: 4, entries: [{ id: "1", section: "user", text: "已有偏好", source: "user" }] };

    let pendingReads = 0;
    apiClient.defaults.adapter = async (config) => {
        const respond = (data: unknown) => ({ data: { code: 0, data }, config, headers: {}, status: 200, statusText: "OK" });
        if (config.url === "/agent/memory") return respond(doc);
        if (config.url === "/agent/memory/revisions") {
            if (config.params?.status !== "pending") throw new Error("历史接口异常");
            if (++pendingReads === 1) throw new Error("待确认建议读取失败");
            return respond({ revisions: [{ id: "pending", status: "pending", summary: "新增偏好建议", changes: [] }] });
        }
        if (config.url === "/agent/memory/revisions/pending/decide") return respond({ ...doc, pendingCount: 0, revision: 2, entries: [...doc.entries, { id: "2", section: "notes", text: "新偏好已保存" }] });
        throw new Error("unexpected " + config.url);
    };

    await renderSettings(<AgentMemoryPane />);
    const memory = () => host.textContent;
    await waitForText(memory, "待确认建议读取失败");
    expect(host.textContent).toContain("已有偏好");
    await act(async () => button("重新加载").click());
    await waitForText(memory, "新增偏好建议");
    await act(async () => button("采纳").click());
    await waitForText(memory, "新偏好已保存");
    expect(host.textContent).not.toContain("新增偏好建议");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="记忆修改历史"]')!.click());
    const history = () => document.querySelector('[role="dialog"]')?.textContent;
    await waitForText(history, "历史接口异常");
    expect(history()).not.toContain("还没有修改记录");
});

test("删除长期记忆失败明确报错并保留正文，重试成功才移除", async () => {
    const doc = { mode: "auto", capacity: 5000, revision: 3, pendingCount: 0, charCount: 4, entries: [{ id: "1", section: "notes", text: "保留这条", source: "user" }] };
    const writes: unknown[] = [];
    apiClient.defaults.adapter = async (config) => {
        if (config.url !== "/agent/memory") throw new Error("unexpected " + config.url);
        if (config.method === "put") {
            writes.push(JSON.parse(config.data));
            if (writes.length === 1) throw new Error("删除暂不可用");
        }
        const data = config.method === "put" ? { ...doc, entries: [], revision: 4, charCount: 0 } : doc;
        return { data: { code: 0, data }, config, headers: {}, status: 200, statusText: "OK" };
    };
    await renderSettings(<AgentMemoryPane />);
    const remove = async () => {
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="删除这条记忆"]')!.click());
        await act(async () => button("删除").click());
        await settle();
    };
    await remove();
    expect(document.body.textContent).toContain("删除暂不可用");
    expect(host.textContent).toContain("保留这条");
    await remove();
    expect(writes).toEqual([
        { revision: 3, entries: [] },
        { revision: 3, entries: [] },
    ]);
    expect(host.textContent).not.toContain("保留这条");
});
