import { isGuestWorkspacePath } from "@/lib/guest-workspace";

export type AuthView = "login" | "register" | "recovery";
export type AuthDialogView = AuthView | "wechat-registration";

const AUTH_VIEW_PATHS: Record<AuthView, string> = {
    login: "/login",
    register: "/register",
    recovery: "/forgot-password",
};

const REFERRAL_CODE_STORAGE_KEY = "yingce:referral-code";

/** 只接受站内路径，防止 next 被用作开放重定向。 */
export function safeAuthNext(value: string | null | undefined) {
    if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
    return value;
}

/** 可直接打开弹窗的地址；回到首页时省略 next。 */
export function authPageURL(view: AuthView, next?: string | null) {
    const target = safeAuthNext(next);
    return target === "/" ? AUTH_VIEW_PATHS[view] : `${AUTH_VIEW_PATHS[view]}?next=${encodeURIComponent(target)}`;
}

/** 不需要登录也能打开的页面：弹窗可以直接叠在这些页面上。 */
export function isPublicAuthLanding(pathname: string) {
    return isGuestWorkspacePath(pathname) || pathname.startsWith("/share/");
}

/**
 * 直达 /login 等地址时，优先在游客可访问的 next 上打开弹窗。
 * 若 next 需要登录，则先在首页打开弹窗，登录成功后再进入 next。
 */
export function authDialogLanding(next: string) {
    const target = safeAuthNext(next);
    const pathname = target.split(/[?#]/)[0] || "/";
    return isPublicAuthLanding(pathname) ? target : "/";
}

/** 推广码只存会话级缓存：用户从推广链接进入后切换登录与注册仍能归属，关闭浏览器后失效。 */
export function rememberReferralCode(value: string | null | undefined) {
    const code = (value || "").trim();
    if (code) window.sessionStorage.setItem(REFERRAL_CODE_STORAGE_KEY, code);
}

export function readReferralCode() {
    return window.sessionStorage.getItem(REFERRAL_CODE_STORAGE_KEY) || "";
}

export function clearReferralCode() {
    window.sessionStorage.removeItem(REFERRAL_CODE_STORAGE_KEY);
}
