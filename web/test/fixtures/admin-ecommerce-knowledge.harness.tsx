import { expect, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("https://admin.example.test/admin/ecommerce/library");

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { apiClient } = await import("@/services/api/request");
const { default: KnowledgePage } = await import("@/pages/admin/ecommerce-knowledge-page");

test("搜索切换时撤销旧请求，迟到结果和失败重试不会显示旧条目", async () => {
    const slow = Promise.withResolvers<void>();
    let oldSignal: AbortSignal | undefined;
    let failNext = false;
    const request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data: unknown;
        if (config.url === "/ecommerce/knowledge/stats") data = { sources: [], entryCount: 2, sourceCount: 0 };
        else if (config.url === "/ecommerce/knowledge/entries") {
            const keyword = config.params.keyword;
            if (keyword === "运动服装") {
                oldSignal = config.signal as AbortSignal;
                await slow.promise;
            }
            if (failNext) {
                failNext = false;
                throw new Error("知识条目暂不可用");
            }
            data = { entries: [{ id: "entry", title: keyword || "全部服饰", reviewStatus: "approved" }], total: 1, page: 1, limit: 20 };
        } else throw new Error("Unexpected request " + config.url);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () =>
            root.render(
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <KnowledgePage />
                    </App>
                </ConfigProvider>,
            ),
        );
        const entries = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent?.includes("知识条目"))!;
        await act(async () => entries.click());
        const input = host.querySelector<HTMLInputElement>('[placeholder="搜索知识标题"]')!;
        const search = async (value: string) => {
            await act(async () => {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
                input.dispatchEvent(new Event("input", { bubbles: true }));
            });
            await act(async () => input.closest(".ant-input-search")!.querySelector<HTMLButtonElement>("button.ant-btn")!.click());
        };
        await search("运动服装");
        await search("防风裤");
        expect(oldSignal?.aborted).toBe(true);
        await act(async () => slow.resolve());
        expect(host.textContent).toContain("防风裤");
        expect(host.textContent).not.toContain("运动服装");
        failNext = true;
        await search("外套");
        expect(host.textContent).toContain("知识条目暂不可用");
        expect(host.textContent).not.toContain("防风裤");
        await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === "刷新")!.click());
        expect(host.textContent).toContain("外套");
        expect(host.textContent).not.toContain("知识条目暂不可用");
    } finally {
        slow.resolve();
        await act(async () => root.unmount());
        request.mockRestore();
        host.remove();
    }
});
