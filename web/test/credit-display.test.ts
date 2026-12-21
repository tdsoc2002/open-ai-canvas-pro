import { expect, test } from "bun:test";
import { formatCreditDisplay, formatCredits, formatExactCredits } from "@/constant/credits";
import { teamCredits } from "@/lib/team-query-keys";
import { parseCreditAmount } from "@/lib/credit-format";
import { emptyUserGroupForm, formatPoints, userGroupInput } from "@/pages/admin/user-groups/user-group-form";

test("短剧非零预算在输入和回填之间保留六位精度，非法值不会变成不限预算", () => {
    expect(parseCreditAmount("0.05")).toBe(50_000);
    expect(parseCreditAmount("0.000001")).toBe(1);
    for (const amount of [0, 1, 50_000, 1_234_567, Number.MAX_SAFE_INTEGER]) {
        expect(parseCreditAmount(formatExactCredits(amount, false))).toBe(amount);
    }
    for (const value of ["-1", "0.0000001", "1.2.3", "0..", "NaN", "9007199254.740992"]) expect(parseCreditAmount(value)).toBeUndefined();
});

test("credit display rounds to two decimals and keeps trailing zeros", () => {
    expect(formatCreditDisplay(0)).toBe("0.00");
    expect(formatCreditDisplay(7_000_000)).toBe("7.00");
    expect(formatCreditDisplay(1_234_999)).toBe("1.23");
    expect(formatCreditDisplay(1_235_000)).toBe("1.24");
    expect(formatCreditDisplay(-1_235_000)).toBe("-1.24");
    expect(formatCreditDisplay(-1)).toBe("0.00");
    expect(formatCreditDisplay(1_234_500_000, "de-DE")).toBe("1.234,50");
    expect(formatCreditDisplay(1, "de-DE")).toBe("<0,01");
    expect(formatCredits(1_234_999)).toBe("1.23");
    expect(formatCredits(10_000)).toBe("0.01");
    expect(formatCredits(1)).toBe("<0.01");
});

test("管理员调账与发码核对保留微积分的精度和方向", () => {
    expect(formatExactCredits(0)).toBe("0");
    expect(formatExactCredits(-1)).toBe("-0.000001");
    expect(formatExactCredits(20_125_000)).toBe("20.125");
    expect(formatExactCredits(15_375_000)).toBe("15.375");
    expect(formatExactCredits(Number.MAX_SAFE_INTEGER)).toBe("9,007,199,254.740991");
});

test("space credit display also uses exactly two decimal places", () => {
    expect(teamCredits(83_964_016)).toBe("83.96");
    expect(teamCredits(83_965_000)).toBe("83.97");
    expect(teamCredits(84_000_000)).toBe("84.00");
});

test("conversion rate display does not change the value sent to the server", () => {
    expect(formatPoints(7_235_001)).toBe("7.24");
    expect(userGroupInput({ ...emptyUserGroupForm(), pointsPerUsd: 7.235001 }).pointsPerUsdMicrocredits).toBe(7_235_001);
});
