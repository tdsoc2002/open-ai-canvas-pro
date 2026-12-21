import { App, Button } from "antd";
import { CreditCard } from "@/components/ui/icons";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PaymentCheckoutCode } from "@/components/payment-checkout-code";
import { AppModal } from "@/components/ui/product/app-modal";
import { translate } from "@/i18n";
import { createClientUUID } from "@/lib/client-id";
import { paymentOrderGrantLabel } from "@/lib/payment-order-grant";
import { formatPaymentExchangeRate } from "@/lib/payment-options";
import { closePaymentOrder, createPaymentOrder, formatPaymentAmount, getPaymentOrder, queryPaymentOrder, refreshPaymentCheckout, type PaymentOrder, type PaymentOrderCheckout } from "@/services/api/payments";

function grantedText(order: PaymentOrder) {
    return order.productKind === "storage" ? translate("account.payment.grantedStorage") : order.productKind === "mixed" ? translate("account.payment.grantedMixed") : translate("account.payment.grantedCredits");
}

function notGrantedText(order: PaymentOrder) {
    return order.productKind === "storage" ? translate("account.payment.closedStorage") : order.productKind === "mixed" ? translate("account.payment.closedMixed") : translate("account.payment.closedCredits");
}

const orderActions = { query: queryPaymentOrder, close: closePaymentOrder, refresh: refreshPaymentCheckout };
type OrderView = { id?: string; updating: boolean };

/**
 * 在线支付下单、扫码、轮询、关单与重建收银台的共用流程。
 * onGranted 对每个订单只触发一次，调用方在其中刷新余额或容量。
 */
export function usePaymentOrderFlow({ onGranted }: { onGranted: (order: PaymentOrder) => Promise<void> | void }) {
    const { t } = useTranslation();
    const { message } = App.useApp();
    const [order, setOrder] = useState<PaymentOrder | null>(null);
    const [open, setOpen] = useState(false);
    const [creating, setCreating] = useState(false);
    const [querying, setQuerying] = useState(false);
    const [clock, setClock] = useState(Date.now());
    const idempotencyKey = useRef("");
    const creatingRef = useRef(false);
    const grantedOrderIds = useRef(new Set<string>());
    const activeOrder = useRef<OrderView | null>(null);
    const onGrantedRef = useRef(onGranted);
    onGrantedRef.current = onGranted;

    // 同一笔订单也可能被关闭再打开。只允许本次打开产生的响应更新收银台。
    const selectOrder = (id?: string) => {
        const current = { id, updating: false };
        activeOrder.current = current;
        setQuerying(false);
        return current;
    };

    const applyOrder = async (next: PaymentOrder, current: OrderView) => {
        if (!activeOrder.current) return;
        // 关掉收银台只结束展示。已发出的查单确认到账后，仍需刷新当前账户的权益。
        if (current === activeOrder.current) setOrder(next);
        if (next.status !== "credited" || grantedOrderIds.current.has(next.id)) return;
        grantedOrderIds.current.add(next.id);
        await onGrantedRef.current(next);
    };

    useEffect(
        () => () => {
            activeOrder.current = null;
        },
        [],
    );

    useEffect(() => {
        if (!open || !order || !["created", "pending", "closing"].includes(order.status)) return;
        const interval = window.setInterval(() => {
            void updateOrder("query", true);
        }, 4_000);
        return () => window.clearInterval(interval);
    }, [open, order?.id, order?.status]);

    useEffect(() => {
        if (!open) return;
        const interval = window.setInterval(() => setClock(Date.now()), 1_000);
        return () => window.clearInterval(interval);
    }, [open]);

    /** 切换商品或支付方式后必须换新的幂等键，否则后端会拒绝“同键不同单”。 */
    const resetIdempotency = () => {
        idempotencyKey.current = "";
    };

    const start = async (checkout: PaymentOrderCheckout) => {
        if (creatingRef.current) return false;
        creatingRef.current = true;
        const current = selectOrder();
        setCreating(true);
        try {
            if (!idempotencyKey.current) idempotencyKey.current = createClientUUID();
            const result = await createPaymentOrder({ ...checkout, idempotencyKey: idempotencyKey.current });
            idempotencyKey.current = "";
            current.id = result.order.id;
            await applyOrder(result.order, current);
            if (current !== activeOrder.current) return true;
            if (result.order.checkout.mode === "redirect" && result.order.checkout.url) {
                window.location.assign(result.order.checkout.url);
                return true;
            }
            setOpen(true);
            return true;
        } catch (error) {
            if (current === activeOrder.current) message.error(error instanceof Error ? error.message : t("account.payment.createFailed"));
            return false;
        } finally {
            creatingRef.current = false;
            setCreating(false);
        }
    };

    /** 支付跳转返回后展示指定订单的结果。 */
    const showOrder = async (orderId: string) => {
        const current = selectOrder(orderId);
        setOpen(false);
        try {
            const result = await getPaymentOrder(orderId);
            if (current !== activeOrder.current) return;
            setOpen(true);
            await applyOrder(result.order, current);
        } catch (error) {
            if (current === activeOrder.current) message.error(error instanceof Error ? error.message : t("account.payment.loadFailed"));
        }
    };

    async function updateOrder(action: keyof typeof orderActions, silent = false) {
        const current = activeOrder.current;
        if (!current?.id || current.id !== order?.id || current.updating) return;
        current.updating = true;
        setQuerying(true);
        try {
            const { order: next } = await orderActions[action](current.id);
            await applyOrder(next, current);
            if (current !== activeOrder.current || silent) return;
            if (next.status === "credited") message.success(grantedText(next));
            else if (action === "close" && next.status === "closed") message.success(t("account.payment.orderClosed"));
            else if (next.status === "closed") message.warning(notGrantedText(next));
            else if (action === "refresh" && next.checkout.mode === "redirect" && next.checkout.url) window.location.assign(next.checkout.url);
            else if (action === "query") message.info(t("account.payment.notConfirmed"));
        } catch (error) {
            if (!silent && current === activeOrder.current) message.error(error instanceof Error ? error.message : t(`account.payment.${action}Failed`));
        } finally {
            current.updating = false;
            if (current === activeOrder.current) setQuerying(false);
        }
    }

    const close = () => {
        selectOrder();
        setOpen(false);
    };

    const dialog = (
        <AppModal
            open={open}
            title={
                order?.status === "credited"
                    ? order.productKind === "storage"
                        ? t("account.payment.storageDone")
                        : order.productKind === "mixed"
                          ? t("account.payment.mixedDone")
                          : t("account.payment.topupDone")
                    : order?.checkout.mode === "qr_code"
                      ? t("account.payment.scanTitle")
                      : t("account.payment.confirmTitle")
            }
            centered
            width={430}
            onCancel={close}
            footer={paymentFooter(
                order,
                querying,
                close,
                () => updateOrder("close"),
                () => updateOrder("query"),
                () => updateOrder("refresh"),
            )}
        >
            {order ? (
                <div className="workspace-wallet-payment">
                    <span className="workspace-wallet-payment-icon">
                        <CreditCard />
                    </span>
                    <strong>{formatPaymentAmount(order.amountFen, order.currency)}</strong>
                    {order.chargeCurrency && order.chargeCurrency !== order.currency ? (
                        <span>
                            {order.exchangeRate
                                ? t("account.payment.chargeWithRate", { amount: formatPaymentAmount(order.chargeAmountFen, order.chargeCurrency), rate: formatPaymentExchangeRate(order.exchangeRate) })
                                : t("account.payment.charge", { amount: formatPaymentAmount(order.chargeAmountFen, order.chargeCurrency) })}
                        </span>
                    ) : null}
                    {order.items && order.items.length > 1 ? (
                        <ul className="grid max-h-52 w-full gap-2 overflow-y-auto text-left">
                            {order.items.map((item) => (
                                <li key={item.productId} className="flex justify-between gap-3">
                                    <span className="min-w-0 break-words">
                                        {item.productName}
                                        <small className="block text-muted-foreground">{paymentOrderGrantLabel(item)}</small>
                                    </span>
                                    <span className="shrink-0 tabular-nums">{formatPaymentAmount(item.amountFen, item.currency)}</span>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p>
                            {order.productName} · {paymentOrderGrantLabel(order)}
                        </p>
                    )}
                    {order.status === "pending" && order.checkout.mode === "qr_code" && order.checkout.value ? (
                        <>
                            <PaymentCheckoutCode value={order.checkout.value} />
                            <span>{t("account.payment.scanHint")}</span>
                        </>
                    ) : null}
                    {order.status === "pending" && order.checkout.mode === "redirect" && order.checkout.url ? (
                        <Button type="primary" href={order.checkout.url}>
                            {t("account.payment.continuePayment")}
                        </Button>
                    ) : null}
                    <PaymentStatus order={order} now={clock} />
                </div>
            ) : null}
        </AppModal>
    );

    return { order, creating, start, showOrder, resetIdempotency, close, dialog };
}

function PaymentStatus({ order, now }: { order: PaymentOrder; now: number }) {
    const { t } = useTranslation();
    if (order.status === "credited") return <div className="workspace-wallet-payment-status is-success">{grantedText(order)}</div>;
    if (order.status === "closed") return <div className="workspace-wallet-payment-status">{notGrantedText(order)}</div>;
    if (order.status === "create_failed") return <div className="workspace-wallet-payment-status is-error">{t("account.payment.createCheckoutFailed")}</div>;
    if (order.status === "closing" || order.status === "created") return <div className="workspace-wallet-payment-status">{t(`account.payment.status.${order.status}`)}</div>;
    const remaining = Math.max(0, Math.floor((new Date(order.expiresAt).getTime() - now) / 1000));
    const hours = Math.floor(remaining / 3600);
    const minutes = Math.floor((remaining % 3600) / 60);
    const seconds = remaining % 60;
    return <div className="workspace-wallet-payment-status">{t("account.payment.remaining", { time: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` })}</div>;
}

function paymentFooter(order: PaymentOrder | null, loading: boolean, close: () => void, cancel: () => Promise<void>, query: () => Promise<void>, retry: () => Promise<void>) {
    if (order && ["created", "pending", "closing"].includes(order.status))
        return [
            <Button key="cancel" disabled={loading} onClick={() => void cancel()}>
                {translate("account.payment.closeOrder")}
            </Button>,
            <Button key="query" type="primary" loading={loading} onClick={() => void query()}>
                {translate("account.payment.paid")}
            </Button>,
        ];
    if (order?.status === "create_failed")
        return [
            <Button key="cancel" disabled={loading} onClick={() => void cancel()}>
                {translate("account.payment.closeOrder")}
            </Button>,
            <Button key="retry" type="primary" loading={loading} onClick={() => void retry()}>
                {translate("account.payment.regenerate")}
            </Button>,
        ];
    return [
        <Button key="done" type="primary" onClick={close}>
            {translate("account.payment.done")}
        </Button>,
    ];
}
