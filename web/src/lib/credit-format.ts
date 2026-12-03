type CreditFormatOptions = { locale?: string; fixed?: boolean; roundUp?: boolean };

function formatCreditNumber(value: number, { locale = "zh-CN", fixed = false, roundUp = false }: CreditFormatOptions = {}) {
    return value.toLocaleString(locale, {
        minimumFractionDigits: fixed ? 2 : 0,
        maximumFractionDigits: 2,
        roundingMode: roundUp ? "ceil" : "halfExpand",
        signDisplay: "negative",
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
