import { ArrowLeftRight, ArrowRight, FileText, Film, Image as ImageIcon, Play } from "@/components/ui/icons";
import { useTranslation } from "react-i18next";

export type CanvasShowcasePreview = "workflow" | "storyboard" | "comparison";

const scene = "/images/auth-stage-canyon.webp";

export function CreationCanvasShowcasePreview({ kind }: { kind: CanvasShowcasePreview }) {
    const { t } = useTranslation();

    if (kind === "comparison") {
        return (
            <div className="creation-canvas-showcase is-comparison">
                <div className="creation-canvas-showcase-comparison">
                    <img src={scene} alt="" decoding="async" />
                    <img className="is-new-version" src={scene} alt="" decoding="async" />
                    <span className="creation-canvas-showcase-caption is-original">{t("create.showcase.hero.comparison.original")}</span>
                    <span className="creation-canvas-showcase-caption is-revised">{t("create.showcase.hero.comparison.revised")}</span>
                    <span className="creation-canvas-showcase-divider">
                        <ArrowLeftRight />
                    </span>
                </div>
            </div>
        );
    }

    if (kind === "storyboard") {
        return (
            <div className="creation-canvas-showcase is-storyboard">
                <div className="creation-canvas-showcase-node">
                    <div className="creation-canvas-showcase-node-heading">
                        <FileText />
                        <span>{t("create.showcase.hero.storyboard.promptLabel")}</span>
                    </div>
                    <p className="creation-canvas-showcase-prompt">{t("create.showcase.hero.storyboard.prompt")}</p>
                </div>
                <span className="creation-canvas-showcase-connector">
                    <ArrowRight />
                </span>
                <div className="creation-canvas-showcase-node is-output">
                    <div className="creation-canvas-showcase-node-heading">
                        <Film />
                        <span>{t("create.showcase.hero.storyboard.output")}</span>
                    </div>
                    <div className="creation-canvas-showcase-shots">
                        {["wide", "medium", "close"].map((shot) => (
                            <span key={shot} className={`is-${shot}`}>
                                <img src={scene} alt="" decoding="async" />
                            </span>
                        ))}
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="creation-canvas-showcase is-workflow">
            <div className="creation-canvas-showcase-node">
                <div className="creation-canvas-showcase-node-heading">
                    <ImageIcon />
                    <span>{t("create.showcase.hero.workflow.reference")}</span>
                </div>
                <div className="creation-canvas-showcase-frame">
                    <img src={scene} alt="" decoding="async" />
                </div>
            </div>
            <span className="creation-canvas-showcase-connector">
                <ArrowRight />
            </span>
            <div className="creation-canvas-showcase-node is-output">
                <div className="creation-canvas-showcase-node-heading">
                    <Film />
                    <span>{t("create.showcase.hero.workflow.video")}</span>
                </div>
                <div className="creation-canvas-showcase-frame is-video">
                    <img src={scene} alt="" decoding="async" />
                    <span>
                        <Play />
                    </span>
                </div>
            </div>
        </div>
    );
}
