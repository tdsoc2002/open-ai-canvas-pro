import { useQuery } from "@tanstack/react-query";
import { Button, Pagination, Skeleton } from "antd";
import { CreditCard, RefreshCw } from "@/components/ui/icons";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { currentLocale } from "@/i18n";
import { cn } from "@/lib/utils";
import { formatPaymentAmount, listPaymentOrders } from "@/services/api/payments";
import { useUserStore } from "@/stores/use-user-store";

export const paymentOrdersQueryKey = ["payment-orders"] as const;

export function PaymentOrdersPanel({ onOpen }: { onOpen: (id: string) => void }) {
    const { t } = useTranslation();
    const userId = useUserStore((state) => state.user?.id);
    const [page, setPage] = useState(1);
    const query = useQuery({ queryKey: [...paymentOrdersQueryKey, userId, page], queryFn: ({ signal }) => listPaymentOrders(page, signal), enabled: Boolean(userId) });
    return (
        <div className="workspace-wallet-content is-history">
            <div className="workspace-wallet-history-toolbar">
                <h3>{t("account.payment.ordersTitle")}</h3>
                <Button type="text" icon={<RefreshCw />} loading={query.isFetching} onClick={() => void query.refetch()}>
                    {t("common.refresh")}
                </Button>
            </div>
            <div className="workspace-wallet-history-scroll">
                {query.isError ? (
                    <div role="alert" className="workspace-wallet-inline-state is-error">
                        {query.error.message}
                    </div>
                ) : query.isPending ? (
                    <Skeleton active />
                ) : query.data?.orders.length ? (
                    <ul className="workspace-wallet-orders">
                        {query.data.orders.map((order) => (
                            <li key={order.id} className="workspace-wallet-order-row">
                                <div className="workspace-wallet-order-main">
                                    <strong>{order.productName}</strong>
                                    <span className="workspace-wallet-order-meta">
                                        <code>{order.merchantOrderNo}</code>
                                        <span aria-hidden="true">·</span>
                                        <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString(currentLocale(), { hour12: false })}</time>
                                    </span>
                                </div>
                                <div className="workspace-wallet-order-side">
                                    <span className={cn("workspace-wallet-order-status", `is-${order.status}`)}>{t(`account.payment.status.${order.status}`)}</span>
                                    <b className="workspace-wallet-order-amount">{formatPaymentAmount(order.amountFen, order.currency)}</b>
                                    <Button size="small" type={order.status === "pending" ? "primary" : "default"} onClick={() => onOpen(order.id)}>
                                        {t(order.status === "pending" ? "account.payment.continuePayment" : "account.payment.viewOrder")}
                                    </Button>
                                </div>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <div className="workspace-wallet-empty h-full">
                        <CreditCard />
                        <strong>{t("account.payment.ordersEmpty")}</strong>
                    </div>
                )}
            </div>
            <Pagination current={page} total={query.data?.total || 0} pageSize={20} hideOnSinglePage showSizeChanger={false} onChange={setPage} />
        </div>
    );
}
