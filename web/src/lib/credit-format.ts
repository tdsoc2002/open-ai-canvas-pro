type CreditFormatOptions = { locale?: string; fixed?: boolean; roundUp?: boolean };

function roundCreditNumber(value: number, roundUp: boolean) {
    if (!Number.isFinite(value)) return value;
    const scaled = Math.abs(value) * 100;
    const rounded = roundUp ? Math.ceil(value * 100 - 1e-9) / 100 : (Math.sign(value) * Math.floor(scaled + 0.5 + 1e-9)) / 100;
    // 消除 -0，等价于 Intl.NumberFormat v3 的 signDisplay: "negative"。
    return rounded === 0 ? 0 : rounded;
}

function formatCreditNumber(value: number, { locale = "zh-CN", fixed = false, roundUp = false }: CreditFormatOptions = {}) {
    return roundCreditNumber(value, roundUp).toLocaleString(locale, {
        minimumFractionDigits: fixed ? 2 : 0,
        maximumFractionDigits: 2,
    });
}

export function formatCreditPoints(value: number, locale = "zh-CN") {
    return formatCreditQuote(value, { locale, fixed: true });
}

export function formatCreditDisplay(microcredits: number, locale = "zh-CN") {
    return formatCreditPoints(microcredits / 1_000_000, locale);
}

// 划转和流水需逐位核对，余额上限也不能四舍五入成一个实际无法转出的数。
export function formatTransactionCredits(microcredits: number, locale = "zh-CN", fixed = true) {
    if (microcredits % 10_000 === 0) return formatMicrocreditQuote(microcredits, { locale, fixed });
    return locale === "zh-CN" ? formatExactCredits(microcredits) : (microcredits / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 6 });
}

export function formatCredits(microcredits: number) {
    return formatMicrocreditQuote(microcredits);
}

export function parseCreditAmount(value: string): number | undefined {
    if (!/^\d+(?:\.\d{1,6})?$/.test(value.trim())) return undefined;
    const [whole, fraction = ""] = value.trim().split(".");
    const result = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
    return Number.isSafeInteger(result) ? result : undefined;
}

// 调账和预算需要逐位对应流水，先拆整数和余数，避免大额除法吞掉最后一位。
export function formatExactCredits(microcredits: number, useGrouping = true) {
    const absolute = Math.abs(microcredits);
    const whole = Math.trunc(absolute / 1_000_000).toLocaleString("zh-CN", { useGrouping });
    const fraction = String(absolute % 1_000_000)
        .padStart(6, "0")
        .replace(/0+$/, "");
    return `${microcredits < 0 ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function formatCreditQuote(value: number, options?: CreditFormatOptions) {
    if (!options?.roundUp && value > 0 && value < 0.01) return `<${formatCreditNumber(0.01, options)}`;
    return formatCreditNumber(value, options);
}

export function formatMicrocreditQuote(microcredits: number, options?: CreditFormatOptions) {
    return formatCreditQuote(microcredits / 1_000_000, options);
}
