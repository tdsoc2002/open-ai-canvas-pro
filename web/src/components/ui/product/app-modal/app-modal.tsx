import { Modal, type ModalProps } from "antd";
import type { CSSProperties } from "react";

// 用途：产品弹窗壳。消费 token 由内容自己负责。接管 AntD Modal 的重复 flush 内边距与全屏铺满契约。
const FLUSH_STYLES = {
    container: { padding: 0, overflow: "hidden" },
    body: { padding: 0 },
} as const;

const FULLSCREEN_STYLES = {
    wrapper: { overflow: "hidden" },
    container: { padding: 0, overflow: "hidden", width: "100vw", height: "100dvh", borderRadius: 0, border: 0, boxShadow: "none" },
    body: { padding: 0, height: "100%" },
} as const;

const FULLSCREEN_MODAL_STYLE: CSSProperties = {
    top: 0,
    maxWidth: "100vw",
    height: "100dvh",
    margin: 0,
    padding: 0,
};

export type AppModalProps = ModalProps & {
    /** 内容自带外壳时去掉 AntD 默认内边距，避免每个业务弹窗复制同一套 styles。 */
    flush?: boolean;
    /** 100vw × 100dvh 贴边铺满视口，去掉 AntD 默认安全边距、圆角与阴影。 */
    fullscreen?: boolean;
};

export function AppModal({ flush = false, fullscreen = false, destroyOnHidden = true, centered = true, width, style, styles, ...props }: AppModalProps) {
    const mergeResolvedStyles = (resolved: unknown) => {
        const base = resolved && typeof resolved === "object" ? (resolved as Record<string, unknown>) : {};
        if (!flush && !fullscreen) return base;
        const wrapper = base.wrapper && typeof base.wrapper === "object" ? (base.wrapper as CSSProperties) : {};
        const container = base.container && typeof base.container === "object" ? (base.container as CSSProperties) : {};
        const body = base.body && typeof base.body === "object" ? (base.body as CSSProperties) : {};
        if (fullscreen) {
            return {
                ...base,
                wrapper: { ...wrapper, ...FULLSCREEN_STYLES.wrapper },
                container: { ...container, ...FULLSCREEN_STYLES.container },
                body: { ...body, ...FULLSCREEN_STYLES.body },
            };
        }
        return {
            ...base,
            container: { ...container, ...FLUSH_STYLES.container },
            body: { ...body, ...FLUSH_STYLES.body },
        };
    };
    const mergedStyles = typeof styles === "function" ? (info: { props: ModalProps }) => mergeResolvedStyles(styles(info)) : mergeResolvedStyles(styles);

    return (
        <Modal destroyOnHidden={destroyOnHidden} centered={fullscreen ? false : centered} width={fullscreen ? "100vw" : width} style={fullscreen ? { ...FULLSCREEN_MODAL_STYLE, ...style } : style} {...props} styles={mergedStyles as ModalProps["styles"]} />
    );
}
