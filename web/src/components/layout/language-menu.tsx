import { Dropdown } from "antd";
import { Check, Languages } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

import { isMultilingualEnabled, switchLocale } from "@/i18n";
import { SUPPORTED_LOCALES, type AppLocale } from "@/i18n/locales";
import { useLocaleStore } from "@/stores/use-locale-store";

import "./language-menu.css";

/**
 * 顶栏界面语言入口。
 * 选项显示各语言自称 + 英文名，切换后整页刷新（见 switchLocale）。
 */
export function LanguageMenu() {
    const { t } = useTranslation();
    const locale = useLocaleStore((state) => state.locale);
    if (!isMultilingualEnabled()) return null;
    return (
        <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            rootClassName="language-menu-dropdown"
            menu={{
                selectedKeys: [locale],
                items: SUPPORTED_LOCALES.map((item) => ({
                    key: item.code,
                    label: (
                        <span className="language-menu-option" lang={item.code}>
                            <span className="language-menu-option-copy">
                                <strong>{item.label}</strong>
                                <small>{item.english}</small>
                            </span>
                            {item.code === locale ? <Check aria-hidden className="language-menu-option-check" /> : null}
                        </span>
                    ),
                })),
                onClick: ({ key }) => switchLocale(key as AppLocale),
            }}
        >
            <button type="button" className="app-workspace-topbar-icon-button language-menu-trigger" aria-label={t("language.selectLabel")} title={t("language.selectLabel")}>
                <Languages aria-hidden />
            </button>
        </Dropdown>
    );
}

/** 设置页使用的语言卡片组：一眼看到全部语言，当前语言用 aria-pressed 标出。 */
export function LanguageOptionGrid() {
    const locale = useLocaleStore((state) => state.locale);
    return (
        <div className="language-option-grid" role="group">
            {SUPPORTED_LOCALES.map((item) => (
                <button key={item.code} type="button" lang={item.code} className="language-option-card" aria-pressed={item.code === locale} onClick={() => switchLocale(item.code)}>
                    <span>
                        <strong>{item.label}</strong>
                        <small>{item.english}</small>
                    </span>
                    {item.code === locale ? <Check aria-hidden /> : null}
                </button>
            ))}
        </div>
    );
}
