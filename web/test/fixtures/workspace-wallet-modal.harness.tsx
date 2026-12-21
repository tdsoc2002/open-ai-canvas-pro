import { afterAll, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import type { WalletHistoryEntry, WalletHistoryType, WalletSummary } from "../../src/services/api/wallet";

const dom = new Window({ url: "https://canvas.example/" });
for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    localStorage: dom.localStorage,
    HTMLElement: dom.HTMLElement,
    SVGElement: dom.SVGElement,
    Element: dom.Element,
    ShadowRoot: dom.ShadowRoot,
    Event: dom.Event,
    KeyboardEvent: dom.KeyboardEvent,
    CustomEvent: dom.CustomEvent,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
})) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
}
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("antd");
const { MemoryRouter } = await import("react-router");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { WorkspaceWalletModal } = await import("../../src/components/layout/workspace-wallet-modal");
const { usePaymentOrderFlow } = await import("../../src/components/payment/use-payment-order-flow");
const { apiClient } = await import("../../src/services/api/request");

afterAll(() => dom.happyDOM.abort());

type WalletRequest = {
    type: WalletHistoryType;
    page: number;
    reply: (entries: WalletHistoryEntry[], total?: number) => void;
    fail: (message: string) => void;
};
const createdAt = "2026-11-17T10:47:32+08:00";
const billing: WalletHistoryEntry = {
    id: "billing",
    type: "billing",
    billingOrderId: "billing",
    billingStatus: "settled",
    reservedMicrocredits: 11_666,
    chargedMicrocredits: 3_904,
    refundedMicrocredits: 7_762,
    model: "expense-model",
    createdAt,
};
const income: WalletHistoryEntry = {
    id: "income",
    type: "payment_topup",
    amountMicrocredits: 1_000_000,
    paymentProviderId: "wechat-native",
    paymentProviderName: "微信支付",
    createdAt,
};

async function renderWallet(initialTab: "income" | "history" | "topup" | "redeem" = "history", actions?: { redeem?: () => Promise<void>; products?: () => Promise<string> }) {
    const requests: WalletRequest[] = [];
    apiClient.defaults.adapter = async (request) => {
        const response = (data: unknown) => ({ status: 200, statusText: "OK", headers: {}, config: request, data: { code: 0, data } });
        if (request.url === "/wallet") {
            return new Promise((resolve, reject) => {
                requests.push({
                    type: request.params.type,
                    page: request.params.page,
                    reply: (entries, total = entries.length) =>
                        resolve(
                            response({
                                account: { userId: "member", availableMicrocredits: 1_000_000, reservedMicrocredits: 0, imageReservedMicrocredits: 1_500_000, videoReservedMicrocredits: 750_000, version: 1, createdAt, updatedAt: createdAt },
                                entries,
                                total,
                                page: request.params.page,
                                pageSize: request.params.pageSize,
                                policy: { signupBonusMicrocredits: 0, checkinBonusMicrocredits: 0, checkedInToday: false },
                            } satisfies WalletSummary),
                        ),
                    fail: (message) => reject(new Error(message)),
                });
            });
        }
        switch (request.url) {
            case "/wallet/redeem":
                if (!actions?.redeem) throw new Error("未预期的兑换请求");
                await actions.redeem();
                return response({ account: { userId: "member" } });
            case "/payments/products":
                return response({ products: actions?.products ? [{ id: "plan", name: await actions.products(), kind: "credits", enabled: true, canPurchase: true, creditsMicrocredits: 2_000_000, amountFen: 123, currency: "USD" }] : [] });
            case "/payments/providers":
                return response({ providers: [] });
            case "/payments/settings":
                return response({ settings: { defaultCurrency: "CNY", usdCnyRate: "" } });
            case "/resources/storage-grants":
                return response({ grants: [] });
            case "/resources/storage-usage":
                return response({ usage: { usedBytes: 0, totalBytes: 1024 ** 3, baseBytes: 1024 ** 3, purchasedBytes: 0, overLimit: false, readOnly: false } });
            default:
                throw new Error(`Unexpected request ${request.url}`);
        }
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = async (open: boolean) =>
        act(async () => {
            root.render(
                <MemoryRouter>
                    <QueryClientProvider client={queryClient}>
                        <App>
                            <WorkspaceWalletModal open={open} initialTab={initialTab} onClose={() => {}} />
                        </App>
                    </QueryClientProvider>
                </MemoryRouter>,
            );
        });
    await render(true);
    return {
        requests,
        render,
        close: async () => {
            await act(async () => root.unmount());
            queryClient.clear();
            host.remove();
        },
    };
}

async function clickButton(label: string) {
    const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.replace(/\s/g, "") === label || item.getAttribute("aria-label") === label);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    await act(async () => button!.click());
}

test("the empty top-up view keeps storage visible and offers direct redemption", async () => {
    const modal = await renderWallet("topup");
    try {
        expect(document.querySelector(".workspace-wallet-shell")?.firstElementChild?.getAttribute("role")).toBe("tablist");
        expect(document.querySelector(".wallet-topup-group.is-storage h3")?.textContent).toBe("存储空间套餐");
        const notice = document.querySelector(".wallet-topup-unavailable");
        expect(notice?.textContent).toContain("在线充值暂不可用");
        expect(document.body.textContent).not.toContain("暂未上架存储空间套餐");
        const redeem = notice?.querySelector("button");
        expect(redeem).toBeTruthy();
        await act(async () => redeem?.click());
        expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("兑换");
        expect(document.querySelector(".workspace-wallet-redeem-row input")).toBeTruthy();
        expect(document.querySelector(".wallet-topup-group.is-storage")).toBeNull();
    } finally {
        await modal.close();
    }
});

test("income sits before expenses, paginates separately and ignores late responses from the other tab", async () => {
    const modal = await renderWallet();
    try {
        const labels = [...document.querySelectorAll('[role="tab"]')].map((item) => item.textContent);
        expect(labels.indexOf("充值记录") + 1).toBe(labels.indexOf("积分消耗历史"));
        expect(modal.requests[0]).toMatchObject({ type: "expenses", page: 1 });
        await act(async () => modal.requests[0]!.reply([billing], 21));
        expect(document.querySelector(".workspace-wallet-sidebar-reserved")?.textContent).toBe("冻结 2.25");
        const expenseTable = document.querySelector(".workspace-wallet-expenses");
        expect(expenseTable?.textContent).toContain("expense-model");
        expect(expenseTable?.querySelector("time")?.getAttribute("datetime")).toBe(createdAt);
        expect(expenseTable?.querySelector(".workspace-wallet-expense-amount")?.textContent).toBe("<0.01");
        await clickButton("下一页");
        expect(modal.requests[1]).toMatchObject({ type: "expenses", page: 2 });

        await clickButton("充值记录");
        expect(modal.requests[2]).toMatchObject({ type: "income", page: 1 });
        expect(document.querySelector(".workspace-wallet-expenses")).toBeNull();
        await act(async () => modal.requests[2]!.reply([income], 21));
        expect(document.body.textContent).toContain("充值渠道：微信支付");
        expect(document.body.textContent).toContain("第 1 / 2 页");
        await act(async () => modal.requests[1]!.reply([{ ...billing, model: "过期消费响应" }], 41));
        expect(document.body.textContent).not.toContain("过期消费响应");
        expect(document.body.textContent).toContain("充值渠道：微信支付");

        await clickButton("下一页");
        expect(modal.requests[3]).toMatchObject({ type: "income", page: 2 });
        await act(async () => modal.requests[3]!.reply([{ ...income, id: "redeem", type: "redeem" }], 21));
        expect(document.body.textContent).toContain("兑换码充值");
        expect(document.body.textContent).toContain("第 2 / 2 页");

        await clickButton("积分消耗历史");
        expect(modal.requests[4]).toMatchObject({ type: "expenses", page: 1 });
        expect(document.body.textContent).not.toContain("兑换码充值");
        await act(async () => modal.requests[4]!.reply([]));
        expect(document.body.textContent).toContain("还没有积分记录");
        expect(document.body.textContent).not.toContain("还没有充值记录");
        expect(document.querySelector(".workspace-wallet-pagination")).toBeNull();
    } finally {
        await modal.close();
    }
});

test("opening income directly uses its own empty state and retry filter", async () => {
    const modal = await renderWallet("income");
    try {
        expect(modal.requests[0]).toMatchObject({ type: "income", page: 1 });
        expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("充值记录");
        await act(async () => modal.requests[0]!.fail("充值历史暂时无法读取"));
        expect(document.body.textContent).toContain("充值历史暂时无法读取");
        expect(document.body.textContent).not.toContain("还没有充值记录");
        await clickButton("重试");
        expect(modal.requests[1]).toMatchObject({ type: "income", page: 1 });
        await act(async () => modal.requests[1]!.reply([]));
        expect(document.body.textContent).toContain("还没有充值记录");
        expect(document.body.textContent).not.toContain("充值历史暂时无法读取");
        expect(document.body.textContent).not.toContain("还没有积分记录");
    } finally {
        await modal.close();
    }
});

test("兑换码回车提交时不能重复兑换，切换充值记录后到账刷新当前列表", async () => {
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    const modal = await renderWallet("redeem", {
        redeem: async () => {
            calls++;
            await gate.promise;
        },
    });
    try {
        await act(async () => modal.requests[0]!.reply([]));
        const input = document.querySelector<HTMLInputElement>(".workspace-wallet-redeem-row input")!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, "value")!.set!.call(input, "a".repeat(32));
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        const enter = () =>
            act(async () => {
                for (const event of ["keydown", "keyup"]) input.dispatchEvent(new KeyboardEvent(event, { key: "Enter", code: "Enter", bubbles: true }));
            });
        await enter();
        await enter();
        await clickButton("充值记录");
        await act(async () => modal.requests[1]!.reply([]));
        await act(async () => gate.resolve());
        expect(calls).toBe(1);
        expect(modal.requests.at(-1)).toMatchObject({ type: "income", page: 1 });
        await act(async () => modal.requests.at(-1)!.reply([{ ...income, type: "redeem" }]));
        expect(document.body.textContent).toContain("兑换码充值");
    } finally {
        gate.resolve();
        await modal.close();
    }
});

test("钱包重开时迟到的商品响应不会覆盖新商品，读取失败后不能使用旧价格", async () => {
    const stale = Promise.withResolvers<string>();
    let attempt = 0;
    const modal = await renderWallet("topup", {
        products: async () => {
            attempt++;
            if (attempt === 1) return stale.promise;
            if (attempt === 2) return "当前商品";
            throw new Error("商品已下架");
        },
    });
    const card = () => document.querySelector(".wallet-topup-card");
    try {
        await modal.render(false);
        await modal.render(true);
        expect(card()?.getAttribute("title")).toBe("当前商品");
        await act(async () => stale.resolve("上一次的商品"));
        expect(card()?.getAttribute("title")).toBe("当前商品");
        await modal.render(false);
        await modal.render(true);
        expect(card()).toBeNull();
        expect(document.body.textContent).toContain("商品已下架");
    } finally {
        stale.resolve("上一次的商品");
        await modal.close();
    }
});

async function renderPayment(status: (url: string) => Promise<string>) {
    const granted: string[] = [];
    const root = createRoot(document.createElement("div"));
    let flow: ReturnType<typeof usePaymentOrderFlow>;
    function Payment() {
        flow = usePaymentOrderFlow({
            onGranted: (order) => {
                granted.push(order.id);
            },
        });
        return flow.dialog;
    }
    apiClient.defaults.adapter = async (config) => {
        const url = config.url!;
        const id = url.split("/")[3];
        const order = { id, status: await status(url), productName: id, productKind: "credits", creditsMicrocredits: 500_000, amountFen: 125, currency: "USD", checkout: { mode: "" }, expiresAt: createdAt };
        return { status: 200, statusText: "OK", headers: {}, config, data: { code: 0, data: { order } } };
    };
    await act(async () =>
        root.render(
            <App>
                <Payment />
            </App>,
        ),
    );
    return { granted, show: (id: string) => flow.showOrder(id), order: () => flow.order, dismiss: () => flow.close(), isOpen: () => flow.dialog.props.open, close: () => act(async () => root.unmount()) };
}

test("查看第二笔订单后，迟到的第一笔订单不能覆盖当前收银台", async () => {
    const old = Promise.withResolvers<string>();
    const modal = await renderPayment(async (url) => (url.endsWith("/A") ? old.promise : "credited"));
    try {
        const first = modal.show("A");
        await act(async () => modal.show("B"));
        await act(async () => {
            old.resolve("pending");
            await first;
        });
        expect(modal.order()?.id).toBe("B");
        expect(modal.granted).toEqual(["B"]);
    } finally {
        await modal.close();
    }
});

test("支付查询未返回时轮询不会叠加请求，到账后仅刷新一次余额", async () => {
    const intervals = spyOn(window, "setInterval");
    const slow = Promise.withResolvers<string>();
    let queries = 0;
    const modal = await renderPayment(async (url) => {
        if (!url.endsWith("/query")) return "pending";
        queries++;
        return slow.promise;
    });
    try {
        await act(async () => modal.show("A"));
        const tick = intervals.mock.calls.find(([, delay]) => delay === 4000)![0] as () => void;
        await act(async () => tick());
        await act(async () => tick());
        await act(async () => slow.resolve("credited"));
        expect(queries).toBe(1);
        expect(modal.granted).toEqual(["A"]);
    } finally {
        await modal.close();
        intervals.mockRestore();
    }
});

test("手动查单后关掉收银台，已经到账的结果仍刷新余额，且不重开弹窗", async () => {
    const slow = Promise.withResolvers<string>();
    const modal = await renderPayment(async (url) => (url.endsWith("/query") ? slow.promise : "pending"));
    try {
        await act(async () => modal.show("A"));
        await clickButton("我已完成支付");
        await act(async () => modal.dismiss());
        await act(async () => slow.resolve("credited"));
        expect(modal.granted).toEqual(["A"]);
        expect(modal.isOpen()).toBe(false);
    } finally {
        slow.resolve("credited");
        await modal.close();
    }
});

test("重建支付入口时查到订单已到账也刷新权益，来回查看不重复触发", async () => {
    let first = true;
    const modal = await renderPayment(async () => {
        if (!first) return "credited";
        first = false;
        return "create_failed";
    });
    try {
        await act(async () => modal.show("A"));
        await clickButton("重新生成支付入口");
        expect(modal.granted).toEqual(["A"]);
        await act(async () => modal.show("B"));
        await act(async () => modal.show("A"));
        expect(modal.granted).toEqual(["A", "B"]);
    } finally {
        await modal.close();
    }
});
