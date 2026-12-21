import { Coins, CreditCard, FlameFilled } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { currentLocale } from "@/i18n";
import { formatExactCredits, formatMicrocreditQuote, formatTransactionCredits } from "@/lib/credit-format";
import { generationErrorMessage } from "@/lib/generation-error";
import { cn } from "@/lib/utils";
import type { WalletBillingEntry, WalletCreditEntry, WalletHistoryEntry } from "@/services/api/wallet";
import { normalizeRawModelName } from "@/stores/config-model-options";
import { modelDisplayName, normalizeModelOptionValue, useConfigStore } from "@/stores/use-config-store";

const ledgerTitleKeys = {
    consume: "account.wallet.ledger.consume",
    refund: "account.wallet.ledger.refund",
    payment_topup: "account.wallet.ledger.paymentTopup",
    redeem: "account.wallet.ledger.redeem",
    referral_commission: "account.wallet.ledger.referral",
    admin_grant: "account.wallet.ledger.adminAdjustment",
    admin_adjustment: "account.wallet.ledger.adminAdjustment",
    signup_bonus: "account.wallet.ledger.signupBonus",
    team_transfer: "account.wallet.ledger.teamTransfer",
    checkin_bonus: "account.wallet.ledger.checkinBonus",
} satisfies Record<WalletCreditEntry["type"], string>;

export function WalletHistoryRow({ entry }: { entry: WalletCreditEntry }) {
    const { t } = useTranslation();
    const positive = entry.amountMicrocredits > 0;
    const arkGroup = entry.scene === "ark_asset_group";
    const note = entry.note && entry.type !== "team_transfer" ? (arkGroup ? entry.note : generationErrorMessage(entry.note)) : "";
    const title = arkGroup ? t("account.wallet.ledger.arkAssetGroup") : t(ledgerTitleKeys[entry.type]);
    const providerName = entry.type === "payment_topup" ? entry.paymentProviderName || entry.paymentProviderId : undefined;
    const source = providerName ? t("account.wallet.ledger.paymentSource", { channel: providerName }) : "";
    const description = (arkGroup ? [note] : [source, entry.scene, entry.model, note]).filter(Boolean).join(" · ");

    return (
        <article className="workspace-wallet-ledger-row">
            <span className={cn("workspace-wallet-ledger-icon", positive && "is-income")} aria-hidden="true">
                {positive ? <Coins /> : <CreditCard />}
            </span>
            <div className="workspace-wallet-ledger-main">
                <strong>{title}</strong>
                {description ? (
                    <span className="workspace-wallet-ledger-description" title={description}>
                        {description}
                    </span>
                ) : null}
            </div>
            <div className="workspace-wallet-ledger-meta">
                <b title={formatExactCredits(entry.amountMicrocredits)}>
                    {positive ? "+" : ""}
                    {formatTransactionCredits(entry.amountMicrocredits, currentLocale())}
                </b>
                <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString(currentLocale(), { hour12: false })}</time>
            </div>
        </article>
    );
}

const expenseStatusKeys = {
    reserved: "account.wallet.ledger.pending",
    running: "account.wallet.ledger.pending",
    refunded: "account.wallet.ledger.refundedNoCharge",
    uncertain: "account.wallet.ledger.uncertain",
} satisfies Record<Exclude<WalletBillingEntry["billingStatus"], "settled">, string>;

export function WalletExpenseTable({ entries }: { entries: WalletHistoryEntry[] }) {
    const { t } = useTranslation();
    const config = useConfigStore((state) => state.config);
    const locale = currentLocale();
    const dateFormat = new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" });
    const timeFormat = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

    return (
        <table className="workspace-wallet-expenses" aria-label={t("account.wallet.tabHistory")}>
            <thead>
                <tr>
                    <th scope="col">{t("library.tasks.detail.createdAt")}</th>
                    <th scope="col">{t("library.tasks.detail.model")}</th>
                    <th scope="col" title={t("library.tasks.detail.billing")}>
                        <FlameFilled className="inline-block size-4 align-middle" aria-hidden="true" />
                        <span className="sr-only">{t("library.tasks.detail.billing")}</span>
                    </th>
                </tr>
            </thead>
            <tbody>
                {entries.map((entry) => {
                    const option = normalizeModelOptionValue(entry.model, config.channels);
                    const model = option ? modelDisplayName(config, option) : normalizeRawModelName(entry.model);
                    const isBilling = entry.type === "billing";
                    const titleKey = entry.scene === "ark_asset_group" ? "account.wallet.ledger.arkAssetGroup" : ledgerTitleKeys[isBilling ? "consume" : entry.type];
                    const status = isBilling && entry.billingStatus !== "settled" ? t(expenseStatusKeys[entry.billingStatus]) : "";
                    const amount = isBilling ? entry.chargedMicrocredits : entry.amountMicrocredits;
                    const points = isBilling ? formatMicrocreditQuote(amount, { locale }) : formatTransactionCredits(amount, locale, false);
                    const date = new Date(entry.createdAt);

                    return (
                        <tr key={`${entry.type}:${entry.id}`}>
                            <td>
                                <time dateTime={entry.createdAt}>
                                    <span>{dateFormat.format(date)}</span> <span>{timeFormat.format(date)}</span>
                                </time>
                            </td>
                            <td>
                                <strong>{model || t(titleKey)}</strong>
                                {isBilling && entry.taskId ? (
                                    <span className="workspace-wallet-expense-task">
                                        {t("library.tasks.detail.taskId")} <code>{entry.taskId}</code>
                                    </span>
                                ) : null}
                            </td>
                            <td>
                                {status ? (
                                    <span className="workspace-wallet-expense-status">{status}</span>
                                ) : (
                                    <strong className="workspace-wallet-expense-amount" title={isBilling ? t("account.wallet.ledger.actualCharge", { amount: points }) : t(titleKey)}>
                                        {!isBilling && amount > 0 ? "+" : ""}
                                        {points}
                                    </strong>
                                )}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}
