import type { MouseEvent } from "react";
import { Link, useLocation, type LinkProps } from "react-router";

import { authPageURL, type AuthView } from "@/lib/auth-entry";
import { useAuthDialogStore } from "@/stores/use-auth-dialog-store";

type AuthLoginLinkProps = Omit<LinkProps, "to"> & { view?: AuthView };

/**
 * 游客登录入口。保留真实链接（新标签页打开、复制地址仍指向 /login），
 * 普通点击在当前页面打开登录框，登录后留在原页面。
 */
export function AuthLoginLink({ view = "login", onClick, ...props }: AuthLoginLinkProps) {
    const location = useLocation();
    const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(event);
        const target = event.currentTarget.target;
        if (event.defaultPrevented || (target && target !== "_self")) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        useAuthDialogStore.getState().openDialog(view, null);
    };
    return <Link {...props} to={authPageURL(view, location.pathname + location.search + location.hash)} onClick={handleClick} />;
}
