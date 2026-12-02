import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Skeleton } from "antd";
import { ChevronLeft, ChevronRight, CircleAlert, Coins, CreditCard, HardDrive, History, RefreshCw, TicketCheck, WalletCards } from "@/components/ui/icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";

import { topupProductValue, WalletTopupPanel, type TopupCategory } from "@/components/layout/workspace-wallet-topup";
import { WalletHistoryRow } from "@/components/layout/workspace-wallet-history-row";
import { usePaymentOrderFlow } from "@/components/payment/use-payment-order-flow";
import { PaymentOrdersPanel, paymentOrdersQueryKey } from "@/components/payment/payment-orders-panel";
import { AppModal } from "@/components/ui/product/app-modal";
import { formatCredits } from "@/constant/credits";
import { useAccountFileStorageUsage } from "@/hooks/use-account-file-storage-usage";
import { accountFileStorageUsageQueryKey, accountStorageMeter, formatStorageDuration } from "@/lib/account-storage-usage";
import { estimatePaymentCharge, paymentOptionsFromProviders, type PaymentOption } from "@/lib/payment-options";
import { formatPaymentAmount, getPaymentSettings, listPaymentProviders, listTopupProducts, type PaymentOrder, type PaymentOrderCheckout, type TopupProduct, type TopupProductKind } from "@/services/api/payments";
import { listMyStorageGrants } from "@/services/api/storage-grants";
import { getWallet, redeemCredits, type WalletHistoryType, type WalletSummary } from "@/services/api/wallet";
import { openWorkspaceWallet, WORKSPACE_WALLET_OPEN_EVENT, type WorkspaceWalletOpenDetail } from "@/lib/workspace-wallet";
import { useAppearanceStore } from "@/stores/use-appearance-store";
import { useUserStore } from "@/stores/use-user-store";

type WalletModalTab = "topup" | "redeem" | "income" | "history" | "orders";

const storageGrantsQueryKey = ["account-storage-grants"] as const;
const maxSelectedProducts = 20;

export function WorkspaceWalletHost() {
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const loggedIn = useUserStore((state) => Boolean(state.user));
    const { pathname, search } = useLocation();
    const navigate = useNavigate();
    const [open, setOpen] = useState(false);
    const [openDetail, setOpenDetail] = useState<WorkspaceWalletOpenDetail>({});

    // 积分关闭时仍要能打开充值页购买存储空间。
    const applyOpen = (detail: WorkspaceWalletOpenDetail = {}) => {
        setOpenDetail(detail);
        setOpen(true);
    };

    useEffect(() => {
        const handleOpen = (raw: Event) => {
            applyOpen((raw as CustomEvent<WorkspaceWalletOpenDetail>).detail || {});
        };
        window.addEventListener(WORKSPACE_WALLET_OPEN_EVENT, handleOpen);
        return () => window.removeEventListener(WORKSPACE_WALLET_OPEN_EVENT, handleOpen);
    }, []);

    useEffect(() => {
        if (pathname !== "/wallet") return;
        const params = new URLSearchParams(search);
        openWorkspaceWallet({
            paymentOrderId: params.get("paymentOrder") || undefined,
            paymentInvalid: params.get("payment") === "invalid",
        });
        navigate("/", { replace: true });
    }, [navigate, pathname, search]);

    if (!loggedIn) return null;
    return (
        <WorkspaceWalletModal
            open={open}
            creditsEnabled={creditsEnabled}
            initialTab={openDetail.tab}
            initialCategory={openDetail.category}
            pendingPaymentOrderId={openDetail.paymentOrderId}
            paymentInvalid={openDetail.paymentInvalid}
            onClose={() => {
                setOpen(false);
                setOpenDetail({});
            }}
        />
    );
}

export function WorkspaceWalletModal({
    open,
    onClose,
    creditsEnabled = true,
    initialTab,
    initialCategory,
    pendingPaymentOrderId,
    paymentInvalid,
}: {
    open: boolean;
    onClose: () => void;
    creditsEnabled?: boolean;
    initialTab?: WalletModalTab;
    initialCategory?: TopupCategory;
    pendingPaymentOrderId?: string;
    paymentInvalid?: boolean;
}) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const redeemPurchaseUrl = useAppearanceStore((state) => state.appearance.redeemPurchaseUrl);
    const [tab, setTab] = useState<WalletModalTab>("topup");
    const [focusKind, setFocusKind] = useState<TopupProductKind | undefined>();
    const [walletResult, setWalletResult] = useState<{ type: WalletHistoryType; data: WalletSummary } | null>(null);
    const [walletLoading, setWalletLoading] = useState(false);
    const [walletError, setWalletError] = useState("");
    const [page, setPage] = useState(1);
    const [products, setProducts] = useState<TopupProduct[]>([]);
    const [paymentOptions, setPaymentOptions] = useState<PaymentOption[]>([]);
    const [usdCnyRate, setUsdCnyRate] = useState("");
    const [paymentsLoading, setPaymentsLoading] = useState(false);
    const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
    const [selectedOptionKey, setSelectedOptionKey] = useState("");
    const [checkout, setCheckout] = useState<{ products: TopupProduct[]; paymentName: string; request: PaymentOrderCheckout } | null>(null);
    const [code, setCode] = useState("");
    const [redeeming, setRedeeming] = useState(false);
    const requestSequence = useRef(0);
    const redeemTabRef = useRef<HTMLButtonElement>(null);
    const storageQuery = useAccountFileStorageUsage(open);
    const storageMeter = accountStorageMeter(storageQuery.data);
    const grantsQuery = useQuery({ queryKey: storageGrantsQueryKey, queryFn: listMyStorageGrants, enabled: open });

    const selectedProducts = useMemo(() => products.filter((item) => selectedProductIds.includes(item.id)), [products, selectedProductIds]);
    const selectedCurrency = selectedProducts[0]?.currency;
    const selectedTotal = selectedProducts.reduce((sum, product) => sum + product.amountFen, 0);
    const selectedOption = useMemo(() => paymentOptions.find((item) => item.key === selectedOptionKey), [paymentOptions, selectedOptionKey]);
    const selectedCharge = selectedCurrency && selectedOption ? estimatePaymentCharge(selectedTotal, selectedCurrency, selectedOption.settlementCurrency, usdCnyRate) : null;
    const activeTab: WalletModalTab = creditsEnabled || tab === "orders" ? tab : "topup";
    const historyType = activeTab === "income" ? "income" : "expenses";
    const wallet = walletResult?.data;
    const historyWallet = walletResult?.type === historyType ? walletResult.data : undefined;

    const reloadWallet = async (targetPage = page, targetType: WalletHistoryType = historyType) => {
        if (!creditsEnabled) return;
        const sequence = ++requestSequence.current;
        setWalletLoading(true);
        setWalletError("");
        try {
            const result = await getWallet(targetPage, 20, targetType);
            if (sequence === requestSequence.current) setWalletResult({ type: targetType, data: result });
        } catch (error) {
            if (sequence === requestSequence.current) setWalletError(error instanceof Error ? error.message : t("account.wallet.loadFailed"));
        } finally {
            if (sequence === requestSequence.current) setWalletLoading(false);
        }
    };

    const openHistory = (nextTab: "income" | "history") => {
        setTab(nextTab);
        setPage(1);
        void reloadWallet(1, nextTab === "income" ? "income" : "expenses");
    };

    useEffect(() => {
        if (!open) return;
        setTab(initialTab || "topup");
        setFocusKind(initialCategory && initialCategory !== "all" ? initialCategory : undefined);
        setPage(1);
        void reloadWallet(1, initialTab === "income" ? "income" : "expenses");
        setPaymentsLoading(true);
        Promise.all([listTopupProducts(), listPaymentProviders(), getPaymentSettings()])
            .then(([productResult, providerResult, settingsResult]) => {
                const enabledProducts = productResult.products.filter((item) => item.enabled);
                const usableProviders = providerResult.providers.filter((item) => item.enabled && item.pluginEnabled && item.configured);
                const options = paymentOptionsFromProviders(usableProviders);
                setProducts(enabledProducts);
                setPaymentOptions(options);
                setUsdCnyRate(settingsResult.settings.usdCnyRate || "");
                setSelectedProductIds([]);
                setSelectedOptionKey((current) => (current && options.some((item) => item.key === current) ? current : options[0]?.key || ""));
            })
            .catch((error) => message.error(error instanceof Error ? error.message : t("account.wallet.configLoadFailed")))
            .finally(() => setPaymentsLoading(false));
    }, [open]);

    useEffect(() => {
        if (!open || !paymentInvalid) return;
        message.error(t("account.wallet.paymentInvalid"));
    }, [open, paymentInvalid]);

    const announceWalletUpdated = async () => {
        setPage(1);
        await reloadWallet(1);
        window.dispatchEvent(new CustomEvent("wallet:updated"));
    };

    const announceGranted = async (order: PaymentOrder) => {
        if (order.productKind === "storage" || order.productKind === "mixed") {
            await Promise.all([queryClient.invalidateQueries({ queryKey: accountFileStorageUsageQueryKey }), queryClient.invalidateQueries({ queryKey: storageGrantsQueryKey })]);
            if (order.productKind === "storage") return;
        }
        await announceWalletUpdated();
    };

    const payment = usePaymentOrderFlow({ onGranted: announceGranted });

    useEffect(() => {
        if (payment.order) void queryClient.invalidateQueries({ queryKey: paymentOrdersQueryKey });
    }, [payment.order, queryClient]);

    useEffect(() => {
        payment.resetIdempotency();
    }, [selectedProductIds, selectedOptionKey]);

    // 合计换算后可能低于支付渠道的最小货币单位。
    useEffect(() => {
        if (!selectedCurrency || selectedCharge) return;
        const next = paymentOptions.find((option) => estimatePaymentCharge(selectedTotal, selectedCurrency, option.settlementCurrency, usdCnyRate));
        if (next) setSelectedOptionKey(next.key);
    }, [selectedCurrency, selectedTotal, selectedCharge, paymentOptions, usdCnyRate]);

    useEffect(() => {
        if (!open || !pendingPaymentOrderId) return;
        void payment.showOrder(pendingPaymentOrderId);
    }, [open, pendingPaymentOrderId]);

    const redeem = async () => {
        const normalized = code.trim().toLowerCase();
        if (normalized.length !== 32) {
            message.error(t("account.wallet.redeemCodeInvalid"));
            return;
        }
        setRedeeming(true);
        try {
            await redeemCredits(normalized);
            setCode("");
            await announceWalletUpdated();
            message.success(t("account.wallet.redeemSuccess"));
        } catch (error) {
            message.error(error instanceof Error ? error.message : t("account.wallet.redeemFailed"));
        } finally {
            setRedeeming(false);
        }
    };

    const toggleProduct = (id: string) => {
        if (payment.creating) return;
        if (selectedProductIds.includes(id)) {
            setSelectedProductIds((current) => current.filter((item) => item !== id));
            return;
        }
        const product = products.find((item) => item.id === id);
        if (selectedCurrency && selectedCurrency !== product?.currency) {
            message.info(t("account.wallet.topup.sameCurrency"));
            return;
        }
        if (selectedProductIds.length >= maxSelectedProducts) {
            message.info(t("account.wallet.topup.selectionLimit", { count: maxSelectedProducts }));
            return;
        }
        setSelectedProductIds((current) => [...current, id]);
    };

    const reviewPayment = () => {
        if (!selectedProducts.length || !selectedOption || !selectedCharge || payment.creating) return;
        if (selectedProducts.some((item) => !item.canPurchase)) {
            message.error(t("account.wallet.productUnavailable"));
            return;
        }
        setCheckout({
            products: selectedProducts,
            paymentName: selectedOption.name,
            request: {
                productIds: selectedProducts.map((item) => item.id),
                providerId: selectedOption.providerId,
                method: selectedOption.method,
                chargeAmountFen: selectedCharge.amountFen,
                chargeCurrency: selectedCharge.currency,
            },
        });
    };

    const confirmPayment = async () => {
        if (!checkout) return;
        setCheckout(null);
        if (await payment.start(checkout.request)) setSelectedProductIds([]);
    };

    const focusProducts = (kind: TopupProductKind) => {
        setTab("topup");
        setFocusKind(kind);
    };

    const account = wallet?.account;
    const available = account ? account.availableMicrocredits + (account.imageAvailableMicrocredits || 0) + (account.videoAvailableMicrocredits || 0) : 0;
    const reserved = account ? account.reservedMicrocredits + (account.imageReservedMicrocredits || 0) + (account.videoReservedMicrocredits || 0) : 0;
    const hasRestrictedCredits = Boolean(account && ((account.imageAvailableMicrocredits || 0) > 0 || (account.videoAvailableMicrocredits || 0) > 0));
    const totalPages = Math.max(1, Math.ceil((historyWallet?.total || 0) / 20));
    const title = creditsEnabled ? t("nav.tools.wallet") : t("account.wallet.titleStorage");

    return (
        <>
            <AppModal
                flush
                open={open}
                title={
                    <span className="workspace-wallet-title">
                        <WalletCards aria-hidden="true" />
                        {title}
                    </span>
                }
                styles={{ header: { margin: 0, background: "transparent" } }}
                footer={null}
                centered
                width="min(1080px, calc(100vw - 28px))"
                onCancel={() => {
                    setCheckout(null);
                    onClose();
                }}
                rootClassName="workspace-wallet-modal"
            >
                <div className="workspace-wallet-shell">
                    <header className="workspace-wallet-header">
                        <div>
                            <span className="workspace-wallet-kicker">
                                <Coins />
                                {creditsEnabled ? t("nav.tools.wallet") : t("account.wallet.topupCenter")}
                            </span>
                            <h2>{creditsEnabled ? t("account.wallet.title") : t("account.wallet.titleStorage")}</h2>
                            {creditsEnabled ? null : <p>{t("account.wallet.descriptionStorage")}</p>}
                        </div>
                        <div className="workspace-wallet-stats">
                            {creditsEnabled ? (
                                <div className="workspace-wallet-balance">
                                    <span>{t("shell.account.availableCredits")}</span>
                                    <strong>{wallet ? formatCredits(available, 6) : "--"}</strong>
                                    <small>
                                        {hasRestrictedCredits && account
                                            ? [
                                                  `通用 ${formatCredits(account.availableMicrocredits, 6)}`,
                                                  (account.imageAvailableMicrocredits || 0) > 0 ? `仅图片 ${formatCredits(account.imageAvailableMicrocredits || 0, 6)}` : null,
                                                  (account.videoAvailableMicrocredits || 0) > 0 ? `仅视频 ${formatCredits(account.videoAvailableMicrocredits || 0, 6)}` : null,
                                              ]
                                                  .filter(Boolean)
                                                  .join(" · ")
                                            : t("account.wallet.reserved", { amount: wallet ? formatCredits(reserved, 6) : "--" })}
                                    </small>
                                </div>
                            ) : null}
                            <button type="button" className="workspace-wallet-balance is-storage" aria-label={t("account.wallet.viewStorage")} onClick={() => focusProducts("storage")}>
                                <span>
                                    <HardDrive className="inline size-3 align-[-1px]" aria-hidden="true" /> {t("account.wallet.storage")}
                                </span>
                                <strong>{storageQuery.data ? `${storageMeter.usedLabel} / ${storageMeter.totalLabel}` : "--"}</strong>
                                <span className="wallet-topup-storage-track" aria-hidden="true">
                                    <span style={{ width: `${storageMeter.percent}%` }} />
                                </span>
                                <small>
                                    {storageMeter.state === "read_only"
                                        ? t("account.wallet.storageReadOnly")
                                        : storageMeter.state === "grace"
                                          ? t("account.wallet.storageGrace")
                                          : storageMeter.purchasedLabel
                                            ? t("account.wallet.storagePurchased", { size: storageMeter.purchasedLabel })
                                            : t("account.layout.storage.remaining", { size: storageMeter.remainingLabel })}
                                </small>
                            </button>
                        </div>
                    </header>

                    <div className="workspace-wallet-tabs" role="tablist" aria-label={t("nav.tools.wallet")}>
                        <button type="button" role="tab" aria-selected={activeTab === "topup"} onClick={() => setTab("topup")}>
                            <WalletCards />
                            {t("account.wallet.tabTopup")}
                        </button>
                        <button type="button" role="tab" aria-selected={activeTab === "orders"} onClick={() => setTab("orders")}>
                            <CreditCard />
                            {t("account.payment.ordersTitle")}
                        </button>
                        {creditsEnabled ? (
                            <>
                                <button ref={redeemTabRef} type="button" role="tab" aria-selected={activeTab === "redeem"} onClick={() => setTab("redeem")}>
                                    <TicketCheck />
                                    {t("account.wallet.tabRedeem")}
                                </button>
                                <button type="button" role="tab" aria-selected={activeTab === "income"} onClick={() => openHistory("income")}>
                                    <Coins />
                                    {t("account.wallet.tabIncome")}
                                </button>
                                <button type="button" role="tab" aria-selected={activeTab === "history"} onClick={() => openHistory("history")}>
                                    <History />
                                    {t("account.wallet.tabHistory")}
                                </button>
                            </>
                        ) : null}
                    </div>

                    {activeTab === "orders" ? (
                        <PaymentOrdersPanel onOpen={(id) => void payment.showOrder(id)} />
                    ) : activeTab === "topup" ? (
                        <WalletTopupPanel
                            loading={paymentsLoading}
                            products={products}
                            paymentOptions={paymentOptions}
                            usdCnyRate={usdCnyRate}
                            focusKind={focusKind}
                            selectedProducts={selectedProducts}
                            onToggleProduct={toggleProduct}
                            selectedOptionKey={selectedOptionKey}
                            onSelectOption={setSelectedOptionKey}
                            creating={payment.creating}
                            onPay={reviewPayment}
                            onRedeem={
                                creditsEnabled
                                    ? () => {
                                          setTab("redeem");
                                          redeemTabRef.current?.focus();
                                      }
                                    : undefined
                            }
                            storageUsage={storageQuery.data}
                            storageGrants={grantsQuery.data?.grants || []}
                            onCleanAssets={() => {
                                onClose();
                                navigate("/assets");
                            }}
                        />
                    ) : activeTab === "redeem" ? (
                        <div className="workspace-wallet-content is-redeem">
                            <section className="workspace-wallet-section is-redeem">
                                <div className="workspace-wallet-section-heading">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h3>{t("account.wallet.redeemTitle")}</h3>
                                        {redeemPurchaseUrl ? (
                                            <a className="workspace-wallet-redeem-link" href={redeemPurchaseUrl} target="_blank" rel="noopener noreferrer">
                                                {t("account.wallet.redeemGet")}
                                            </a>
                                        ) : null}
                                    </div>
                                    <TicketCheck />
                                </div>
                                <div className="workspace-wallet-redeem-row">
                                    <Input size="large" value={code} maxLength={32} placeholder={t("account.wallet.redeemPlaceholder")} onChange={(event) => setCode(event.target.value.replace(/\s/g, ""))} onPressEnter={() => void redeem()} />
                                    <Button size="large" loading={redeeming} disabled={code.trim().length !== 32} onClick={() => void redeem()}>
                                        {t("account.wallet.redeemSubmit")}
                                    </Button>
                                </div>
                            </section>
                        </div>
                    ) : (
                        <div className="workspace-wallet-content is-history">
                            <div className="workspace-wallet-history-toolbar">
                                <h3>{t(activeTab === "income" ? "account.wallet.tabIncome" : "account.wallet.tabHistory")}</h3>
                                <Button type="text" icon={<RefreshCw />} loading={walletLoading} onClick={() => void reloadWallet(page)}>
                                    {t("common.refresh")}
                                </Button>
                            </div>
                            <div className="workspace-wallet-history-scroll">
                                {walletError ? (
                                    <div className="workspace-wallet-inline-state is-error">
                                        <CircleAlert />
                                        <div>
                                            <strong>{t("account.wallet.historyLoadFailed")}</strong>
                                            <span>{walletError}</span>
                                        </div>
                                        <Button onClick={() => void reloadWallet(page)}>{t("common.retry")}</Button>
                                    </div>
                                ) : walletLoading && !historyWallet ? (
                                    <Skeleton active paragraph={{ rows: 6 }} />
                                ) : historyWallet?.entries.length ? (
                                    <div className="workspace-wallet-ledger">
                                        {historyWallet.entries.map((entry) => (
                                            <WalletHistoryRow key={`${entry.type}:${entry.id}`} entry={entry} />
                                        ))}
                                    </div>
                                ) : (
                                    <div className="workspace-wallet-empty">
                                        <History />
                                        <strong>{t(activeTab === "income" ? "account.wallet.incomeEmpty" : "account.wallet.historyEmpty")}</strong>
                                    </div>
                                )}
                            </div>
                            {totalPages > 1 ? (
                                <div className="workspace-wallet-pagination">
                                    <span>{t("account.wallet.pageOf", { page, total: totalPages })}</span>
                                    <button
                                        type="button"
                                        disabled={page <= 1 || walletLoading}
                                        aria-label={t("account.layout.pagination.prev")}
                                        onClick={() => {
                                            const next = page - 1;
                                            setPage(next);
                                            void reloadWallet(next);
                                        }}
                                    >
                                        <ChevronLeft />
                                    </button>
                                    <button
                                        type="button"
                                        disabled={page >= totalPages || walletLoading}
                                        aria-label={t("account.layout.pagination.next")}
                                        onClick={() => {
                                            const next = page + 1;
                                            setPage(next);
                                            void reloadWallet(next);
                                        }}
                                    >
                                        <ChevronRight />
                                    </button>
                                </div>
                            ) : null}
                        </div>
                    )}
                </div>
            </AppModal>

            <AppModal
                open={open && checkout !== null}
                title={t("account.wallet.topup.reviewOrder")}
                centered
                width={470}
                onCancel={() => setCheckout(null)}
                onOk={() => void confirmPayment()}
                okText={t("account.wallet.topup.confirmPayment")}
                cancelText={t("account.wallet.topup.editSelection")}
            >
                {checkout ? (
                    <div className="grid gap-4">
                        <ul className="grid max-h-[min(40vh,20rem)] gap-3 overflow-y-auto">
                            {checkout.products.map((product) => (
                                <li key={product.id} className="flex justify-between gap-3">
                                    <span className="min-w-0 break-words">
                                        {product.name}
                                        <small className="block text-muted-foreground">
                                            {topupProductValue(product)}
                                            {product.kind === "storage" ? ` · ${formatStorageDuration(product.storageDurationDays)}` : ""}
                                        </small>
                                    </span>
                                    <span className="shrink-0 tabular-nums">{formatPaymentAmount(product.amountFen, product.currency)}</span>
                                </li>
                            ))}
                        </ul>
                        <dl className="grid gap-2 border-t border-border pt-3">
                            <div className="flex justify-between gap-3">
                                <dt>{t("account.wallet.topup.paymentMethod")}</dt>
                                <dd>{checkout.paymentName}</dd>
                            </div>
                            <div className="flex justify-between gap-3 font-semibold">
                                <dt>{t("account.wallet.topup.amountDue")}</dt>
                                <dd className="tabular-nums">{formatPaymentAmount(checkout.request.chargeAmountFen, checkout.request.chargeCurrency)}</dd>
                            </div>
                        </dl>
                    </div>
                ) : null}
            </AppModal>
            {payment.dialog}
        </>
    );
}
