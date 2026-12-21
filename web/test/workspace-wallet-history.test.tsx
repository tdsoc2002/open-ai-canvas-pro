import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

import { WalletExpenseTable, WalletHistoryRow } from "@/components/layout/workspace-wallet-history-row";
import type { WalletBillingEntry } from "@/services/api/wallet";

const settled: WalletBillingEntry = {
    id: "order-1",
    type: "billing",
    billingOrderId: "order-1",
    taskId: "task-1",
    billingStatus: "settled",
    reservedMicrocredits: 11_666,
    chargedMicrocredits: 3_904,
    refundedMicrocredits: 7_762,
    model: "archived-expense-model",
    scene: "text",
    createdAt: "2026-11-17T10:47:32+08:00",
};

describe("wallet order history", () => {
    test("shows the model, task ID, time and actual charge in one row", () => {
        const html = renderToStaticMarkup(<WalletExpenseTable entries={[settled]} />);
        expect(html).toContain(">&lt;0.01</strong>");
        expect(html).toContain(settled.model!);
        expect(html).toContain("任务 ID <code>task-1</code>");
        expect(html).toContain(settled.createdAt);
        expect(html).not.toContain("原预留");
        expect(html).not.toContain("消费退款");
        expect(html).not.toContain("+&lt;0.01");
        expect(html.match(/<tr>/g)).toHaveLength(2);
    });

    test("distinguishes sub-cent amounts from zero-cost settlements", () => {
        const tiny = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, reservedMicrocredits: 55, chargedMicrocredits: 5, refundedMicrocredits: 50 }]} />);
        expect(tiny).toContain(">&lt;0.01</strong>");
        const free = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, reservedMicrocredits: 0, chargedMicrocredits: 0, refundedMicrocredits: 0 }]} />);
        expect(free).toContain(">0</strong>");
        expect(free).not.toContain("待结算");
    });

    test("shows the final charge when it exceeds the reservation", () => {
        const html = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, reservedMicrocredits: 2_000_000, chargedMicrocredits: 3_000_000, refundedMicrocredits: 0 }]} />);
        expect(html).toContain(">3</strong>");
        expect(html).not.toContain("原预留");
    });

    test("distinguishes full returns, pending settlement and review", () => {
        const refunded = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, billingStatus: "refunded", chargedMicrocredits: 0, refundedMicrocredits: 11_666, note: "任务取消" }]} />);
        expect(refunded).toContain("已退回 · 未扣费");
        expect(refunded).not.toContain("任务取消");
        expect(refunded).not.toContain("实际消耗");
        for (const billingStatus of ["reserved", "running", "uncertain"] as const) {
            const html = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, billingStatus, chargedMicrocredits: 0, refundedMicrocredits: 0 }]} />);
            expect(html).toContain(billingStatus === "uncertain" ? "费用待核对" : "待结算");
            expect(html).not.toContain("实际消耗");
        }
    });

    test("preserves standalone income and scene-specific titles", () => {
        const income = renderToStaticMarkup(<WalletHistoryRow entry={{ id: "topup", type: "payment_topup", amountMicrocredits: 1_000_000, createdAt: settled.createdAt }} />);
        expect(income).toContain("在线充值");
        expect(income).toContain("+1.00");
        expect(income).toContain('title="1"');
        expect(income).not.toContain("原预留");
        const ark = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...settled, scene: "ark_asset_group", taskId: undefined, model: undefined, note: "角色素材组" }]} />);
        expect(ark).toContain("方舟素材组");
        expect(ark).not.toContain("任务 ID");
        expect(ark).not.toContain("模型调用");
    });

    test("identifies the payment channel, redemption and signed admin adjustments", () => {
        const base = { id: "income", createdAt: settled.createdAt, amountMicrocredits: 1_000_000 };
        const topup = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, type: "payment_topup", paymentProviderId: "wechat-native", paymentProviderName: "微信支付" }} />);
        expect(topup).toContain("在线充值");
        expect(topup).toContain("充值渠道：微信支付");
        expect(topup).toContain("+1");
        const retired = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, type: "payment_topup", paymentProviderId: "retired-channel" }} />);
        expect(retired).toContain("充值渠道：retired-channel");
        const redeem = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, type: "redeem" }} />);
        expect(redeem).toContain("兑换码充值");
        const transfer = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, type: "team_transfer", amountMicrocredits: -1_000_000, note: "fund" }} />);
        expect(transfer).toContain("团队积分划转");
        expect(transfer).not.toContain(">fund<");
        for (const type of ["admin_grant", "admin_adjustment"] as const) {
            const amountMicrocredits = type === "admin_grant" ? 1_000_000 : -1_000_000;
            const adjustment = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, type, amountMicrocredits, note: "人工调整原因" }} />);
            expect(adjustment).toContain("<strong>后台调整</strong>");
            expect(adjustment).toContain("人工调整原因");
            expect(adjustment).toContain(type === "admin_grant" ? "+1" : "-1");
        }
    });

    test("小额调账和团队划转保留微积分方向，鼠标悬停可核对完整金额", () => {
        const base = { id: "small", createdAt: settled.createdAt, type: "admin_adjustment" as const };
        for (const [amountMicrocredits, expected] of [
            [-1, "-0.000001"],
            [2381, "+0.002381"],
            [1_299_999, "+1.299999"],
        ] as const) {
            const html = renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, amountMicrocredits }} />);
            expect(html).toContain(">" + expected + "</b>");
        }
        expect(renderToStaticMarkup(<WalletHistoryRow entry={{ ...base, amountMicrocredits: 1_234_567 }} />)).toContain('title="1.234567"');
        const transfer = renderToStaticMarkup(<WalletExpenseTable entries={[{ ...base, type: "team_transfer", amountMicrocredits: -1 }]} />);
        expect(transfer).toContain(">-0.000001</strong>");
    });
});

test("the real wallet modal supports redemption and separate income and expense histories", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/workspace-wallet-modal.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 30000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain("9 pass");
    expect(output).toContain("0 fail");
}, 35000);
