import { Button, Skeleton } from "antd";
import { ArrowRight, Check, CircleAlert, FolderOpen } from "@/components/ui/icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { PaymentBrandIcon } from "@/components/payment-brand-icons";
import { Callout } from "@/components/ui/product/callout";
import { formatCreditDisplay } from "@/constant/credits";
import { currentLocale, translate } from "@/i18n";
import { accountStorageMeter, accountStorageStateMessage, formatStorageCapacity, formatStorageDate, formatStorageDuration } from "@/lib/account-storage-usage";
import { estimatePaymentCharge, formatPaymentExchangeRate, type PaymentOption } from "@/lib/payment-options";
import { cn } from "@/lib/utils";
import { formatPaymentAmount, type TopupProduct, type TopupProductKind } from "@/services/api/payments";
import type { AccountFileStorageUsage } from "@/services/api/resources";
import { storageGrantActive, type UserStorageGrant } from "@/services/api/storage-grants";

import "./workspace-wallet-topup.css";

export type TopupCategory = "all" | TopupProductKind;

/** 文案保存为 account.wallet.topup.kinds 下的键前缀，渲染时翻译。 */
const KIND_META: Record<TopupProductKind, { key: string }> = {
    credits: { key: "account.wallet.topup.kinds.credits" },
    storage: { key: "account.wallet.topup.kinds.storage" },
};

const SALE_TIME_FORMAT: Intl.DateTimeFormatOptions = { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" };

function productAvailability(product: TopupProduct) {
    if (product.saleStatus === "upcoming") return translate("account.wallet.topup.startsAt", { time: product.saleStartAt ? new Date(product.saleStartAt).toLocaleString(currentLocale(), SALE_TIME_FORMAT) : translate("account.wallet.topup.tbd") });
    if (product.saleStatus === "ended") return translate("account.wallet.topup.ended");
    if (product.saleStatus === "sold_out") return translate("account.wallet.topup.soldOut");
    if (product.saleStrategy === "inventory") return translate("account.wallet.topup.stockRemaining", { count: product.stockRemaining ?? 0 });
    if (product.saleStrategy === "periodic") return translate("account.wallet.topup.periodicLimit", { days: product.periodDays, limit: product.periodPurchaseLimit });
    if (product.saleStrategy === "timed" && product.saleEndAt) return translate("account.wallet.topup.endsAt", { time: new Date(product.saleEndAt).toLocaleString(currentLocale(), SALE_TIME_FORMAT) });
    return "";
}

/** 选中商品的权益摘要，结算栏与核对弹窗共用。 */
export function topupProductValue(product: TopupProduct) {
    return product.kind === "storage" ? `+${formatStorageCapacity(product.storageBytes)}` : translate("account.wallet.topup.creditsValue", { amount: formatCreditDisplay(product.creditsMicrocredits, currentLocale()) });
}

function splitPriceParts(amountFen: number, currency: string): { symbol: string; value: string } {
    const symbol = currency === "USD" ? "$" : "¥";
    const major = amountFen / 100;
    if (amountFen % 100 === 0) {
        return { symbol, value: major.toLocaleString(currentLocale()) };
    }
    return {
        symbol,
        value: major.toLocaleString(currentLocale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    };
}

function splitCreditFigure(product: TopupProduct): { amount: string; unit: string } {
    const locale = currentLocale();
    const rawAmount = formatCreditDisplay(product.creditsMicrocredits, locale);
    const fullValue = topupProductValue(product);
    const unit = fullValue.startsWith(rawAmount) ? fullValue.slice(rawAmount.length).trim() : locale.startsWith("zh") ? "积分" : "credits";
    return {
        amount: rawAmount.replace(/\.00$/, ""),
        unit,
    };
}

/** 充值页顶部分类切换栏。 */
function TopupFilterHeader({ filter, kinds, onFilterChange }: { filter: TopupCategory; kinds: readonly TopupProductKind[]; onFilterChange: (next: TopupCategory) => void }) {
    const { t } = useTranslation();
    const isZh = currentLocale().startsWith("zh");

    const filterItems: Array<{ key: TopupCategory; label: string }> =
        kinds.length > 1
            ? [
                  { key: "all", label: isZh ? "全部" : "All" },
                  { key: "credits", label: t("account.wallet.topup.kinds.credits.group") },
                  { key: "storage", label: isZh ? "存储扩容" : t("account.wallet.topup.kinds.storage.group") },
              ]
            : [{ key: kinds[0] ?? "storage", label: t(`account.wallet.topup.kinds.${kinds[0] ?? "storage"}.group`) }];

    return (
        <div className="wallet-topup-filter-bar">
            <div className="wallet-darkroom-filters" role="group" aria-label={t("account.wallet.tabTopup")}>
                {filterItems.map((item) => {
                    const active = filter === item.key;
                    return (
                        <button key={item.key} type="button" aria-pressed={active} className={cn(active && "is-active")} onClick={() => onFilterChange(item.key)}>
                            {item.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function CreditEditorialCard({ product, featured, selected, onSelect }: { product: TopupProduct; featured: boolean; selected: boolean; onSelect: () => void }) {
    const isZh = currentLocale().startsWith("zh");
    const availability = productAvailability(product);
    const { amount, unit } = splitCreditFigure(product);
    const price = splitPriceParts(product.amountFen, product.currency);

    return (
        <button
            type="button"
            className={cn("wallet-topup-card wallet-darkroom-credit-card", featured && "is-featured", selected && "is-selected")}
            aria-pressed={selected}
            disabled={!product.canPurchase}
            title={product.description ? `${product.name}：${product.description}` : product.name}
            onClick={onSelect}
        >
            <span className="wallet-darkroom-card-top">
                <span className="wallet-darkroom-card-amount">
                    <strong>{amount}</strong>
                    <span className="wallet-darkroom-card-unit">{unit}</span>
                </span>
                {selected ? (
                    <span className="wallet-darkroom-card-check" aria-hidden="true">
                        <Check />
                    </span>
                ) : featured ? (
                    <span className="wallet-darkroom-card-tag">{isZh ? "推荐" : "Popular"}</span>
                ) : null}
            </span>
            <span className="wallet-darkroom-card-foot">
                <span className="wallet-darkroom-price-pill">
                    <em>{price.symbol}</em>
                    <b>{price.value}</b>
                </span>
                {availability ? <small className="wallet-darkroom-card-note">{availability}</small> : null}
            </span>
        </button>
    );
}

function StorageEditorialCard({ product, selected, onSelect }: { product: TopupProduct; selected: boolean; onSelect: () => void }) {
    const availability = productAvailability(product);
    const subtitle = [formatStorageDuration(product.storageDurationDays), availability].filter(Boolean).join(" · ");
    const price = splitPriceParts(product.amountFen, product.currency);

    return (
        <button
            type="button"
            className={cn("wallet-topup-card wallet-darkroom-storage-card", selected && "is-selected")}
            aria-pressed={selected}
            disabled={!product.canPurchase}
            title={product.description ? `${product.name}：${product.description}` : product.name}
            onClick={onSelect}
        >
            <span className="wallet-darkroom-storage-top">
                <strong>+{formatStorageCapacity(product.storageBytes)}</strong>
                {selected ? (
                    <span className="wallet-darkroom-card-check is-compact" aria-hidden="true">
                        <Check />
                    </span>
                ) : null}
            </span>
            <span className="wallet-darkroom-storage-foot">
                <span className="wallet-darkroom-card-price is-storage">
                    <em>{price.symbol}</em>
                    <b>{price.value}</b>
                </span>
                <small>{subtitle}</small>
            </span>
        </button>
    );
}

function TopupGroup({
    kind,
    products,
    selectedProductIds,
    onToggleProduct,
    showEmpty,
    children,
}: {
    kind: TopupProductKind;
    products: TopupProduct[];
    selectedProductIds: string[];
    onToggleProduct: (id: string) => void;
    showEmpty: boolean;
    children?: ReactNode;
}) {
    const { t } = useTranslation();
    const meta = KIND_META[kind];
    const featuredIndex = kind === "credits" && products.length >= 3 ? Math.floor((products.length - 1) / 2) : -1;
    return (
        <section className={cn("wallet-topup-group", `is-${kind}`)} data-topup-kind={kind} aria-labelledby={`wallet-topup-group-${kind}`}>
            <header className="wallet-topup-group-head">
                <h3 id={`wallet-topup-group-${kind}`}>{t(`${meta.key}.group`)}</h3>
                <span className="wallet-topup-group-rule" aria-hidden="true" />
            </header>
            {children}
            {products.length ? (
                <div className={cn("wallet-topup-grid", `is-${kind}`)}>
                    {products.map((product, index) =>
                        kind === "storage" ? (
                            <StorageEditorialCard key={product.id} product={product} selected={selectedProductIds.includes(product.id)} onSelect={() => onToggleProduct(product.id)} />
                        ) : (
                            <CreditEditorialCard key={product.id} product={product} featured={index === featuredIndex && product.canPurchase} selected={selectedProductIds.includes(product.id)} onSelect={() => onToggleProduct(product.id)} />
                        ),
                    )}
                </div>
            ) : showEmpty ? (
                <div className="wallet-topup-group-empty">{t(`${meta.key}.empty`)}</div>
            ) : null}
        </section>
    );
}

function StorageSummary({ usage, grants, onCleanAssets }: { usage?: AccountFileStorageUsage; grants: UserStorageGrant[]; onCleanAssets: () => void }) {
    const { t } = useTranslation();
    const meter = accountStorageMeter(usage);
    const stateMessage = accountStorageStateMessage(meter);
    const activeGrants = grants.filter((grant) => storageGrantActive(grant));
    if (!meter.purchasedLabel && !stateMessage && !activeGrants.length) return null;
    return (
        <div className="wallet-topup-storage">
            {meter.purchasedLabel ? <span className="wallet-topup-storage-split">{t("account.wallet.topup.basePurchased", { base: meter.baseLabel, purchased: meter.purchasedLabel })}</span> : null}
            {stateMessage ? (
                <div className={cn("wallet-topup-storage-alert", meter.state === "read_only" && "is-read-only")} role="status">
                    <CircleAlert aria-hidden="true" />
                    <span>{stateMessage}</span>
                    <Button size="small" icon={<FolderOpen />} onClick={onCleanAssets}>
                        {t("account.layout.storageNotice.cleanUp")}
                    </Button>
                </div>
            ) : null}
            {activeGrants.length ? (
                <ul className="wallet-topup-grants" aria-label={t("account.wallet.topup.activeGrants")}>
                    {activeGrants.slice(0, 4).map((grant) => (
                        <li key={grant.id} title={grant.productName || (grant.source === "admin" ? t("account.wallet.topup.grantAdmin") : t("account.wallet.topup.grantDefault"))}>
                            +{formatStorageCapacity(grant.bytes)} · {grant.expiresAt ? t("account.wallet.topup.expiresAt", { date: formatStorageDate(grant.expiresAt) }) : t("account.wallet.topup.permanent")}
                        </li>
                    ))}
                    {activeGrants.length > 4 ? <li>{t("account.wallet.topup.moreGrants", { count: activeGrants.length - 4 })}</li> : null}
                </ul>
            ) : null}
        </div>
    );
}

export function WalletTopupPanel({
    loading,
    products,
    paymentOptions,
    usdCnyRate,
    focusKind,
    selectedProducts,
    onToggleProduct,
    onClearSelection,
    selectedOptionKey,
    onSelectOption,
    creating,
    onPay,
    onRedeem,
    storageUsage,
    storageGrants,
    onCleanAssets,
}: {
    loading: boolean;
    products: TopupProduct[];
    /** 渠道展开后的支付入口，易支付等聚合渠道的每种支付方式各一个。 */
    paymentOptions: PaymentOption[];
    /** 1 USD 兑换的 CNY，用于预估跨币种渠道的实付金额。 */
    usdCnyRate?: string;
    /** 从充值或容量入口进入时定位对应套餐。 */
    focusKind?: TopupProductKind;
    selectedProducts: TopupProduct[];
    onToggleProduct: (id: string) => void;
    onClearSelection?: () => void;
    selectedOptionKey: string;
    onSelectOption: (key: string) => void;
    creating: boolean;
    onPay: () => void;
    onRedeem?: () => void;
    storageUsage?: AccountFileStorageUsage;
    storageGrants: UserStorageGrant[];
    onCleanAssets: () => void;
}) {
    const { t } = useTranslation();
    const groupsRef = useRef<HTMLDivElement>(null);
    const [filter, setFilter] = useState<TopupCategory>(focusKind || "all");

    useEffect(() => {
        if (focusKind) setFilter(focusKind);
    }, [focusKind]);

    if (loading) {
        return (
            <div className="workspace-wallet-content wallet-topup">
                <div className="wallet-darkroom-header">
                    <TopupFilterHeader filter="all" kinds={["credits", "storage"]} onFilterChange={setFilter} />
                </div>
                <div className="wallet-topup-groups">
                    <Skeleton active paragraph={{ rows: 4 }} />
                </div>
            </div>
        );
    }

    const isZh = currentLocale().startsWith("zh");
    const byKind: Record<TopupProductKind, TopupProduct[]> = {
        credits: products.filter((item) => item.kind !== "storage"),
        storage: products.filter((item) => item.kind === "storage"),
    };
    const kinds = (["credits", "storage"] as const).filter((kind) => byKind[kind].length || kind === "storage");
    const effectiveFilter: TopupCategory = filter !== "all" && kinds.includes(filter) ? filter : "all";
    const visibleKinds = effectiveFilter === "all" ? kinds : kinds.filter((kind) => kind === effectiveFilter);
    const selectedIds = selectedProducts.map((item) => item.id);

    const selectedProduct = selectedProducts[0];
    const selectedOption = paymentOptions.find((option) => option.key === selectedOptionKey);
    const selectedCurrency = selectedProduct?.currency;
    const totalAmountFen = selectedProducts.reduce((sum, item) => sum + item.amountFen, 0);
    const chargeFor = (option: PaymentOption) => (selectedCurrency ? estimatePaymentCharge(totalAmountFen, selectedCurrency, option.settlementCurrency, usdCnyRate) : null);
    const selectedCharge = selectedOption ? chargeFor(selectedOption) : null;
    const showConvertedCharge = Boolean(selectedCurrency && selectedCharge && selectedCharge.currency !== selectedCurrency);
    const selectedOptionPayable = Boolean(selectedOption && (!selectedProducts.length || selectedCharge));

    return (
        <div className={cn("workspace-wallet-content wallet-topup", effectiveFilter !== "all" && `is-single-${effectiveFilter}`)}>
            <div className="wallet-darkroom-header">
                <TopupFilterHeader filter={effectiveFilter} kinds={kinds} onFilterChange={setFilter} />
            </div>
            <div ref={groupsRef} className="wallet-topup-groups">
                {visibleKinds.map((kind) => (
                    <TopupGroup key={kind} kind={kind} products={byKind[kind]} selectedProductIds={selectedIds} onToggleProduct={onToggleProduct} showEmpty={products.length > 0}>
                        {kind === "storage" ? <StorageSummary usage={storageUsage} grants={storageGrants} onCleanAssets={onCleanAssets} /> : null}
                    </TopupGroup>
                ))}

                {products.length === 0 ? (
                    <Callout
                        className="wallet-topup-unavailable"
                        title={t(onRedeem ? "account.wallet.topup.unavailableTitle" : "account.wallet.topup.kinds.storage.empty")}
                        action={
                            onRedeem ? (
                                <Button size="small" onClick={onRedeem}>
                                    {t("account.wallet.tabRedeem")}
                                    <ArrowRight size={14} aria-hidden="true" />
                                </Button>
                            ) : null
                        }
                    >
                        {onRedeem ? t("account.wallet.topup.unavailableDescription") : null}
                    </Callout>
                ) : null}
            </div>

            {products.length ? (
                <footer className="wallet-topup-checkout">
                    <div className="wallet-topup-checkout-summary" aria-live="polite">
                        {selectedProduct ? (
                            <>
                                <span className="wallet-topup-checkout-pill">{t("account.wallet.topup.selectedPlans", { count: selectedProducts.length })}</span>
                                <b className="wallet-topup-checkout-price">
                                    {formatPaymentAmount(totalAmountFen, selectedCurrency)}
                                    {showConvertedCharge && selectedCharge ? (
                                        <small title={usdCnyRate ? t("account.wallet.topup.convertedTitle", { rate: formatPaymentExchangeRate(usdCnyRate) }) : undefined}>
                                            {t("account.wallet.topup.convertedAmount", { amount: formatPaymentAmount(selectedCharge.amountFen, selectedCharge.currency) })}
                                        </small>
                                    ) : null}
                                </b>
                                {onClearSelection ? (
                                    <button type="button" className="wallet-topup-checkout-clear" disabled={creating} onClick={onClearSelection}>
                                        {isZh ? "清空" : "Clear"}
                                    </button>
                                ) : null}
                            </>
                        ) : (
                            <span className="wallet-topup-checkout-hint">{t("account.wallet.topup.selectPlan")}</span>
                        )}
                    </div>
                    <div className="wallet-topup-checkout-actions">
                        {paymentOptions.length ? (
                            <div className="workspace-wallet-providers" role="radiogroup" aria-label={t("account.wallet.topup.paymentMethod")}>
                                {paymentOptions.map((option) => {
                                    const unavailable = Boolean(selectedProducts.length && !chargeFor(option));
                                    return (
                                        <button
                                            key={option.key}
                                            type="button"
                                            role="radio"
                                            aria-checked={selectedOptionKey === option.key}
                                            className={selectedOptionKey === option.key ? "is-selected" : ""}
                                            disabled={unavailable || creating}
                                            title={unavailable ? t("account.wallet.topup.currencyUnsupported", { settlement: option.settlementCurrency, currency: selectedCurrency || "" }) : option.name}
                                            onClick={() => onSelectOption(option.key)}
                                        >
                                            <PaymentBrandIcon providerId={option.providerId} icon={option.icon} compact />
                                            {option.name}
                                        </button>
                                    );
                                })}
                            </div>
                        ) : (
                            <span className="wallet-topup-no-provider">
                                <CircleAlert aria-hidden="true" />
                                <span>{t("account.wallet.topup.noProvider")}</span>
                            </span>
                        )}
                        <Button type="primary" className="wallet-topup-submit" loading={creating} disabled={!selectedProducts.length || selectedProducts.some((item) => !item.canPurchase) || !selectedOptionPayable} onClick={onPay}>
                            {t("account.wallet.topup.reviewOrder")}
                        </Button>
                    </div>
                </footer>
            ) : null}
        </div>
    );
}
