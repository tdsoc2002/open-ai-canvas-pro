import { afterAll, expect, test } from "bun:test";
import { installAdminDom } from "../helpers/admin-dom";

installAdminDom("https://workspace.example.test/referral");
const nativeCustomEvent = globalThis.CustomEvent;
globalThis.CustomEvent = window.CustomEvent;
afterAll(() => {
    globalThis.CustomEvent = nativeCustomEvent;
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App, ConfigProvider } = await import("antd");
const { MemoryRouter } = await import("react-router");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { appQueryClient } = await import("@/lib/query-client");
const { apiClient } = await import("@/services/api/request");
const { useUserStore } = await import("@/stores/use-user-store");
const { default: ReferralPage } = await import("@/pages/referral/index");
const { default: AdminReferralPage } = await import("@/pages/admin/referral/referral-admin-page");

for (const admin of [false, true]) {
    test((admin ? "管理端" : "用户端") + "推广页刷新后跨页核对最新金额，区分无记录与加载失败", async () => {
        const adapter = apiClient.defaults.adapter;
        const original = useUserStore.getState();
        useUserStore.setState({ user: { id: "fixture", role: admin ? "admin" : "user", username: "fixture", displayName: "测试", status: "active" }, hydrated: true, referralAvailable: true });
        const host = document.createElement("div");
        document.body.append(host);
        const root = createRoot(host);
        let count = 0;
        let failed = admin;
        const pages: number[] = [];
        apiClient.defaults.adapter = async (config) => {
            const send = (data: unknown) => ({ data: { data, code: 0 }, status: 200, statusText: "OK", headers: {}, config });
            const page = config.params?.page;
            switch (config.url) {
                case "/admin/settings/referral":
                    return send({ setting: { enabled: true, mode: "all", commissionRateBasisPoints: 1000 } });
                case "/referral":
                    return send({
                        code: "DEMO",
                        mode: "all",
                        commissionRateBasisPoints: 1000,
                        stats: {
                            inviteeCount: 1,
                            paidInviteeCount: count ? 1 : 0,
                            commissionCount: count,
                            orderAmounts: count
                                ? [
                                      { currency: "CNY", amountFen: 1200 },
                                      { currency: "USD", amountFen: (count - 1) * 125 },
                                  ]
                                : [],
                            commissionMicrocredits: count ? (count - 1) * 1_000_000 + 1 : 0,
                        },
                    });
                case "/referral/invitees":
                    return send({ invitees: [{ name: "甲**", createdAt: "2026-11-01T00:00:00Z" }], page, pageSize: 20, total: 1 });
                case admin ? "/admin/referral/commissions" : "/referral/commissions": {
                    if (failed) throw new Error("返佣记录暂不可用");
                    pages.push(page);
                    const commissions = Array.from({ length: count }, (_, i) => ({
                        id: "c" + i,
                        inviterName: "推广员",
                        inviteeName: "甲**",
                        orderCurrency: i === 0 ? "CNY" : "USD",
                        orderAmountFen: i === 0 ? 1200 : 125,
                        commissionMicrocredits: i === 0 ? 1 : 1_000_000,
                        orderCreditsMicrocredits: i === 0 ? 10 : 10_000_000,
                        rateBasisPoints: 1000,
                        createdAt: "2026-11-20T00:00:00Z",
                    }))
                        .reverse()
                        .slice((page - 1) * 20, page * 20);
                    return send({ commissions, total: count, page, pageSize: 20 });
                }
                default:
                    throw new Error("unexpected " + config.url);
            }
        };
        const settle = () =>
            act(async () => {
                await Bun.sleep(35);
            });
        const click = async (label: string) => {
            const button = Array.from(host.querySelectorAll<HTMLElement>("button,[role=radio],label")).find((el) => el.textContent?.replace(/\s/g, "") === label)!;
            await act(async () => button.click());
            await settle();
        };
        const rows = () => host.querySelectorAll(admin ? "tbody tr[data-row-key]" : ".referral-page-record-row");
        try {
            await act(async () =>
                root.render(
                    <MemoryRouter>
                        <QueryClientProvider client={appQueryClient}>
                            <ConfigProvider theme={{ token: { motion: false } }}>
                                <App>{admin ? <AdminReferralPage /> : <ReferralPage />}</App>
                            </ConfigProvider>
                        </QueryClientProvider>
                    </MemoryRouter>,
                ),
            );
            await settle();
            if (admin) {
                expect(host.textContent).toContain("返佣记录暂不可用");
                expect(host.textContent).not.toContain("暂无返佣记录");
                failed = false;
            } else {
                expect(host.querySelectorAll(".referral-page-stat strong")[2]?.textContent).toBe("—");
                await click("返佣记录");
                expect(host.textContent).toContain("暂无返佣记录");
                await click("邀请记录");
            }
            count = 21;
            await click("刷新");
            if (!admin) {
                expect(host.querySelectorAll(".referral-page-stat strong")[2]?.textContent).toBe("¥12.00\n$25.00");
                expect(host.querySelectorAll(".referral-page-stat strong")[3]?.textContent).toBe("20.000001");
                await click("返佣记录");
            }
            expect(rows()).toHaveLength(20);
            await click("2");
            expect(rows()).toHaveLength(1);
            expect(rows()[0]?.textContent).toContain("¥12.00");
            expect(rows()[0]?.textContent).toContain("+0.000001");
            expect(rows()[0]?.textContent).toContain("0.00001");
            await click("1");
            count = 22;
            await click("刷新");
            await click("2");
            expect(rows()).toHaveLength(2);
            expect(rows()[0]?.textContent).toContain("$1.25");
            expect(rows()[1]?.textContent).toContain("¥12.00");
            expect(pages.filter((page) => page === 2)).toHaveLength(2);
            failed = true;
            await click("刷新");
            expect(host.textContent).toContain("返佣记录暂不可用");
            expect(rows()).toHaveLength(0);
            expect(host.querySelectorAll(".app-pagination-total")).toHaveLength(0);
            failed = false;
            await click("重试");
            expect(rows()).toHaveLength(2);
            expect(rows()[0]?.textContent).toContain("$1.25");
        } finally {
            await act(async () => root.unmount());
            host.remove();
            appQueryClient.clear();
            useUserStore.setState(original, true);
            apiClient.defaults.adapter = adapter;
        }
    });
}
