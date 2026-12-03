import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation } from "react-router";

import { useAuthDialogStore } from "@/stores/use-auth-dialog-store";
import { useUserStore } from "@/stores/use-user-store";

const AuthDialog = lazy(() => import("./auth-dialog"));

/**
 * 全局登录弹窗挂载在根路由布局中，登录表单可以使用路由 Hooks。
 * 首次打开前不加载表单代码。
 */
export function AuthDialogHost() {
    const { state } = useLocation();
    const wechatRegistrationNext: unknown = state?.wechatRegistrationNext;
    const open = useAuthDialogStore((state) => state.open);
    const guest = useUserStore((state) => state.hydrated && !state.user);
    const [requested, setRequested] = useState(open);

    useEffect(() => {
        if (guest && typeof wechatRegistrationNext === "string") useAuthDialogStore.getState().openDialog("wechat-registration", wechatRegistrationNext);
    }, [guest, wechatRegistrationNext]);

    useEffect(() => {
        if (open) setRequested(true);
    }, [open]);
    if (!requested) return null;
    return (
        <Suspense fallback={null}>
            <AuthDialog />
        </Suspense>
    );
}
