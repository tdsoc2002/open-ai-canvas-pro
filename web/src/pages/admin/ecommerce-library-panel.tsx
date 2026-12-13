import type { ReactNode } from "react";

/** 「知识与技能」各标签页的内容头：本标签的操作。页面标题与标签切换由外层页面提供。 */
export function EcommerceLibraryPanel({ description, actions, children }: { description?: string; actions?: ReactNode; children: ReactNode }) {
    return (
        <section className="eal-panel">
            {description || actions ? (
                <header className="eal-panel-head">
                    {description ? <p>{description}</p> : null}
                    {actions ? <div className="eal-panel-actions ml-auto">{actions}</div> : null}
                </header>
            ) : null}
            {children}
        </section>
    );
}
