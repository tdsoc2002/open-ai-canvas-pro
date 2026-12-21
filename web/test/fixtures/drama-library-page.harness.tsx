import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("https://user.example.test/projects");
Reflect.deleteProperty(Element.prototype, "animate");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { App, ConfigProvider } = await import("antd");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { appQueryClient } = await import("@/lib/query-client");
const { apiClient } = await import("@/services/api/request");
const { default: DramaList } = await import("@/pages/projects");

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let request: ReturnType<typeof spyOn<typeof apiClient, "request">>;
let total: number;
const pages: number[] = [];

beforeEach(() => {
    pages.length = 0;
    total = 25;
    request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data: unknown;
        if (config.url === "/dramas" && config.method === "get") {
            const { page, pageSize } = config.params;
            pages.push(page);
            const items = Array.from({ length: total }, (_, index) => ({
                project: { id: String(index + 1), name: "草稿" + (index + 1) },
                updatedAt: "2026-01-01T00:00:00Z",
                status: "draft",
                episodeCount: 0,
                doneCount: 0,
                hasDraftForm: true,
            })).slice((page - 1) * pageSize, page * pageSize);
            data = { items, page, pageSize, total, statusCounts: { all: total, draft: total } };
        } else if (config.url === "/dramas/25" && config.method === "delete") {
            total--;
            data = { deleted: true };
        } else throw new Error("Unexpected request " + config.url);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    appQueryClient.clear();
    request.mockRestore();
});

async function render() {
    await act(async () =>
        root.render(
            <MemoryRouter>
                <ConfigProvider theme={{ token: { motion: false } }}>
                    <App>
                        <QueryClientProvider client={appQueryClient}>
                            <DramaList />
                        </QueryClientProvider>
                    </App>
                </ConfigProvider>
            </MemoryRouter>,
        ),
    );
    await settleUntil(() => (total ? Boolean(host.querySelector(".drama-library-card")) : Boolean(host.querySelector(".drama-library-hero"))));
}

async function settleUntil(ready: () => boolean) {
    for (let i = 0; i < 50 && !ready(); i++) {
        await act(async () => {
            await Bun.sleep(10);
        });
    }
    expect(ready()).toBe(true);
}

test("删除第二页最后一部短剧后返回第一页，仍显示其余作品", async () => {
    await render();
    await act(async () => host.querySelector<HTMLButtonElement>(".app-pagination-next")!.click());
    await settleUntil(() => host.querySelectorAll(".drama-library-card").length === 1);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="草稿25 更多操作"]')!.click());
    await settleUntil(() => Boolean(document.querySelector('[role="menuitem"]')));
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("删除作品"))!.click());
    await settleUntil(() => Boolean(document.querySelector('[role="dialog"] .ant-btn-dangerous')));
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] .ant-btn-dangerous')!.click());
    await settleUntil(() => host.querySelectorAll(".drama-library-card").length === 24);
    expect(total).toBe(24);
    expect(pages.at(-1)).toBe(1);
});

test("离开列表保存草稿后立即返回可读新结果", async () => {
    total = 0;
    await render();
    await act(async () => root.render(null));
    total = 1;
    await render();
    expect(host.querySelector<HTMLAnchorElement>(".drama-library-open")?.getAttribute("href")).toBe("/projects/new?draft=1");
});
