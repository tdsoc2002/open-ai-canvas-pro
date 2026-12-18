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

export function formatCredits(microcredits: number) {
    return formatMicrocreditQuote(microcredits);
}

export function formatCreditQuote(value: number, options?: CreditFormatOptions) {
    if (!options?.roundUp && value > 0 && value < 0.01) return `<${formatCreditNumber(0.01, options)}`;
    return formatCreditNumber(value, options);
}

export function formatMicrocreditQuote(microcredits: number, options?: CreditFormatOptions) {
    return formatCreditQuote(microcredits / 1_000_000, options);
}
