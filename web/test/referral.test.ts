import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { formatReferralOrderAmount } from "@/services/api/referral";

test("推广金额按订单币种显示，人民币和美元分别使用各自的最小单位", () => {
    expect(formatReferralOrderAmount(1200, "CNY")).toBe("¥12.00");
    expect(formatReferralOrderAmount(425, "USD")).toBe("$4.25");
    expect(formatReferralOrderAmount(1, "USD")).toBe("$0.01");
    expect(formatReferralOrderAmount(0, "CNY")).toBe("¥0.00");
});

test("缺少原订单币种时，返佣明细与汇总均标明未知", () => {
    expect(formatReferralOrderAmount(1500, "")).toBe("币种未知");
    expect(formatReferralOrderAmount(null, "")).toBe("币种未知");
});

test("用户和管理端刷新推广明细时同步更新其他页金额", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/referral.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 30000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain("2 pass");
}, 35000);
