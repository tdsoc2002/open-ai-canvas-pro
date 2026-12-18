import { useState } from "react";
import { X } from "@/components/ui/icons";

import { browserCompatibility } from "@/lib/browser-compat";

const DISMISS_KEY = "yingce:browser_compat_dismissed";

function readDismissed() {
    try {
        return sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
        return false;
    }
}

export function BrowserCompatBanner() {
    const [dismissed, setDismissed] = useState(() => !browserCompatibility.belowBaseline || readDismissed());

    if (dismissed) return null;

    const dismiss = () => {
        setDismissed(true);
        try {
            sessionStorage.setItem(DISMISS_KEY, "1");
        } catch {
            // 无痕或受限存储环境下仅关闭当前内存态。
        }
    };

    return (
        <div role="status" aria-live="polite" className="fixed inset-x-0 top-3 z-[1100] flex justify-center px-4 pointer-events-none">
            <div className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-2 text-xs text-foreground shadow-md">
                <span>当前浏览器版本较低，可能出现样式或功能异常，建议使用新版 Chrome、Edge 或 Safari。</span>
                <button
                    type="button"
                    onClick={dismiss}
                    aria-label="关闭提示"
                    className="inline-flex shrink-0 items-center justify-center rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                    <X className="size-3.5" aria-hidden />
                </button>
            </div>
        </div>
    );
}
