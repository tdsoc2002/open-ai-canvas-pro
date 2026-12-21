import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";
import type { OfficialAssetRecommendation } from "@/services/api/official-asset-recommendations";

installAdminDom("https://admin.example.test/admin/official-asset-recommendations");

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router");
const { App, ConfigProvider } = await import("antd");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { apiClient } = await import("@/services/api/request");
const { default: Recommendations } = await import("@/pages/admin/official-asset-recommendations-page");

const row = { id: "rec", assetId: "card", title: "角色素材", status: "pending", consentVersion: "commercial-use-v1", consentAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" };
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let request: ReturnType<typeof spyOn<typeof apiClient, "request">>;
const pages: number[] = [];
const reviews: unknown[] = [];
let detail: Partial<OfficialAssetRecommendation>;

beforeEach(async () => {
    pages.length = 0;
    reviews.length = 0;
    detail = {};
    request = spyOn(apiClient, "request").mockImplementation((async (config) => {
        let data: unknown;
        if (config.url === "/admin/official-asset-recommendations") {
            const { page, pageSize } = config.params;
            pages.push(page);
            data = { items: [row], total: 51, page, pageSize };
        } else if (config.url === "/admin/official-asset-recommendations/rec") {
            data = { ...row, ...detail };
        } else if (config.url === "/admin/official-asset-recommendations/rec/review") {
            reviews.push(config.data);
            if (config.data.action === "reject") throw new Error("该推荐已处理");
            data = { ...row, status: "approved" };
        } else throw new Error(`Unexpected request: ${config.method} ${config.url}`);
        return { data: { code: 0, data, msg: "ok" }, status: 200, headers: {} };
    }) as typeof apiClient.request);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
        root.render(
            <MemoryRouter initialEntries={["/admin/official-asset-recommendations"]}>
                <QueryClientProvider client={client}>
                    <ConfigProvider theme={{ token: { motion: false } }}>
                        <App message={{ duration: 0 }}>
                            <Recommendations />
                        </App>
                    </ConfigProvider>
                </QueryClientProvider>
            </MemoryRouter>,
        ),
    );
    await act(async () => {
        await Bun.sleep(20);
    });
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    request.mockRestore();
    client.clear();
});

function button(label: string) {
    const target = Array.from(document.querySelectorAll("button")).find((node) => node.textContent?.replace(/\s/g, "") === label);
    if (!target) throw new Error(`Missing button: ${label}`);
    return target;
}

test("素材推荐超过 50 条时可查看下一页", async () => {
    expect(host.textContent).toContain("角色素材");
    await act(async () => button("2").click());
    expect(pages).toEqual([1, 2]);
});

test("无图且定义缺失的角色快照仍可查看原因，不能发布", async () => {
    detail = { assetKind: "entity", characterSnapshotSource: "submitted", characterSnapshot: { definition: null, visualStatus: "partial", partialReasons: ["未找到角色卡图片"] } };
    await act(async () => button("查看详情").click());
    expect(document.body.textContent).toContain("未找到角色卡图片");
    expect(button("确认发布").disabled).toBe(true);
});

test("角色提交快照的可用图片去重后可审核发布", async () => {
    detail = {
        assetKind: "entity",
        characterSnapshotSource: "submitted",
        characterSnapshot: {
            versionId: "v1",
            definition: { role: "侦探" },
            representations: [{ resourceId: "cover", status: "ready", role: "primary" }],
            images: [{ resourceId: "cover", role: "primary" }],
        },
    };
    await act(async () => button("查看详情").click());
    expect(document.querySelectorAll('img[src$="/admin/resources/cover/file"]')).toHaveLength(1);
    await act(async () => button("确认发布").click());
    expect(reviews).toMatchObject([{ action: "approve", title: "角色素材", description: "侦探" }]);
    expect(document.body.textContent).toContain("已发布到官方素材库");
});

test("音频推荐可在详情中试听", async () => {
    detail = { assetKind: "audio", assetResourceId: "sample" };
    await act(async () => button("查看详情").click());
    expect(document.querySelector("audio[controls]")?.getAttribute("src")).toContain("/admin/resources/sample/file");
});

test("拒绝必须填写原因，保存失败后保留输入并明确报错", async () => {
    await act(async () => button("拒绝").click());
    expect(button("确认").disabled).toBe(true);
    const note = document.querySelector("textarea")!;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, " 请补全素材 ");
        note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("确认").disabled).toBe(false);
    await act(async () => button("确认").click());
    expect(reviews).toEqual([{ action: "reject", reviewerNote: "请补全素材" }]);
    expect(document.body.textContent).toContain("该推荐已处理");
    expect(document.querySelector("textarea")?.value.trim()).toBe("请补全素材");
});
