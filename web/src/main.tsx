import "@/lib/browser-compat";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { reportStartupLoadFailure } from "@/lib/chunk-recovery";
import { bootstrapAppearance } from "@/services/appearance-bootstrap";
import { bootstrapLocale } from "@/services/locale-bootstrap";
import { isIsolatedPrevisRepro } from "@/lib/dev-repro";
import creationHeroTexture from "@/pages/create/assets/creation-hero-otter-texture.webp";

const pathname = window.location.pathname;
if (pathname === "/" || /^(?:\/teams\/[^/]+)?\/create\/?$/.test(pathname)) {
    const mascotPreload = document.createElement("link");
    mascotPreload.rel = "preload";
    mascotPreload.as = "image";
    mascotPreload.href = creationHeroTexture;
    mascotPreload.fetchPriority = "high";
    document.head.append(mascotPreload);
}
if (!isIsolatedPrevisRepro(import.meta.env.DEV, pathname)) {
    void bootstrapAppearance().catch(() => undefined);
    // 部分模块在载入时翻译文案，因此先应用站点语言策略。
    void bootstrapLocale()
        .then(() => (/^\/welcome\/?$/.test(pathname) ? import("./welcome-application") : import("./application")))
        .catch(reportStartupLoadFailure);
} else {
    void import("./application").catch(reportStartupLoadFailure);
}
