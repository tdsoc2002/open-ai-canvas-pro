import type { AppLocale } from "./locales";

type Messages = { avatar: string; site: string; builtIn: string };

export const personalAppearanceMessages: Record<AppLocale, Messages> = {
    "zh-CN": { avatar: "助手形象", site: "跟随站点", builtIn: "小狸" },
    "en-US": { avatar: "Assistant appearance", site: "Site default", builtIn: "Xiaoli" },
    "fr-FR": { avatar: "Apparence de l’assistant", site: "Réglage du site", builtIn: "Xiaoli" },
    "de-DE": { avatar: "Aussehen des Assistenten", site: "Website-Standard", builtIn: "Xiaoli" },
    "ja-JP": { avatar: "アシスタントの外見", site: "サイトの設定に従う", builtIn: "シャオリー" },
    "ko-KR": { avatar: "도우미 외형", site: "사이트 기본값", builtIn: "샤오리" },
};
