import { skipToken, useQuery } from "@tanstack/react-query";
import { Button } from "antd";
import { useId, useState } from "react";

import { SubmitButton } from "@/components/ui/base/buttons/submit-button";
import { videoDraftFinalResolutions } from "@/lib/canvas/canvas-project-generation";
import { readNodeGenerationSpec, resolveGenerationSelection } from "@/lib/canvas/generation-contract";
import { formatMicrocreditQuote } from "@/lib/credit-format";
import { generationErrorMessage } from "@/lib/generation-error";
import { modelQuoteDescription, videoDraftQuoteRequest } from "@/lib/model-pricing";
import { getActiveUserScope } from "@/lib/user-scope";
import { formatVideoResolutionLabel } from "@/lib/video-generation-options";
import { quoteModel } from "@/services/api/logical-models";
import type { AiConfig } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import type { CanvasNodeData } from "@/types/canvas";

export function CanvasVideoDraftActions({
    open,
    running,
    locked,
    config,
    node,
    canvasId,
    onOpenChange,
    onGenerate,
}: {
    open: boolean;
    running: boolean;
    locked: boolean;
    config: AiConfig;
    node: CanvasNodeData;
    canvasId: string;
    onOpenChange: (open: boolean) => void;
    onGenerate: (resolution: string) => void;
}) {
    const panelId = useId();
    const creditsEnabled = useUserStore((state) => state.features.creditsEnabled);
    const [preferredResolution, setPreferredResolution] = useState<string>();
    const model = resolveGenerationSelection(config, readNodeGenerationSpec(node)?.modelSelection);
    const error = node.metadata?.videoDraftError;
    const resolutions = videoDraftFinalResolutions(config, model);
    const resolution = preferredResolution && resolutions.includes(preferredResolution) ? preferredResolution : resolutions[0];
    const label = resolution ? `生成 ${formatVideoResolutionLabel(resolution)} 成片` : "生成成片";
    const request = open && creditsEnabled && !locked && !running && resolution ? videoDraftQuoteRequest(config, model, canvasId, node.metadata?.videoDraftSourceTaskId, resolution) : undefined;
    const pricing = useQuery({
        queryKey: ["canvas-video-draft-quote", getActiveUserScope(), request],
        queryFn: request ? ({ signal }) => quoteModel(request, signal) : skipToken,
        retry: false,
        staleTime: 0,
    });
    const quotePending = pricing.fetchStatus !== "idle";
    const quote = request && !quotePending && pricing.isSuccess ? pricing.data.quote : undefined;
    const cost = quote ? `${quote.estimated ? "≈" : ""}${formatMicrocreditQuote(quote.amountMicrocredits, { fixed: true })}` : undefined;
    const quoteError = request && pricing.isError && !quotePending ? generationErrorMessage(pricing.error) : undefined;

    return (
        <div className="mx-auto flex w-full max-w-[300px] flex-col items-center gap-1.5 pb-1.5">
            <div role="group" aria-label="样片操作" className="flex max-w-full flex-wrap justify-center gap-1 rounded-[var(--r-xl)] border border-[var(--border)] bg-[var(--bg-secondary)] p-1 shadow-[var(--shadow-sm)]">
                <Button type={open ? "text" : "default"} size="small" aria-pressed={!open} onClick={() => onOpenChange(false)}>
                    继续生成样片
                </Button>
                <Button type={open ? "default" : "text"} size="small" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => onOpenChange(!open)}>
                    生成成片
                </Button>
            </div>
            {open ? (
                <div id={panelId} className="flex w-full flex-col gap-2.5 rounded-[var(--r-xl)] border border-[var(--border)] bg-[var(--bg-secondary)] p-3 text-[var(--fs-caption)] shadow-[var(--shadow-lg)]">
                    {resolution ? (
                        <>
                            {resolutions.length > 1 ? (
                                <>
                                    <span>成片分辨率</span>
                                    <div role="group" aria-label="成片分辨率" className="flex gap-1.5">
                                        {resolutions.map((value) => (
                                            <Button
                                                key={value}
                                                className="flex-1"
                                                size="small"
                                                type={value === resolution ? "default" : "text"}
                                                aria-pressed={value === resolution}
                                                disabled={running || locked}
                                                onClick={() => setPreferredResolution(value)}
                                            >
                                                {formatVideoResolutionLabel(value)}
                                            </Button>
                                        ))}
                                    </div>
                                </>
                            ) : null}
                            {quoteError || error ? (
                                <div role="alert" className="break-words text-[var(--text-secondary)]">
                                    {quoteError || error}
                                    {quoteError ? (
                                        <Button size="small" type="link" onClick={() => void pricing.refetch()}>
                                            重新报价
                                        </Button>
                                    ) : null}
                                </div>
                            ) : null}
                            <SubmitButton
                                block
                                size="small"
                                label={label}
                                title={quote ? modelQuoteDescription(quote) : label}
                                cost={cost}
                                costPending={quotePending}
                                disabled={locked || running || Boolean(request && !quote)}
                                onClick={() => onGenerate(resolution)}
                            >
                                {label}
                            </SubmitButton>
                        </>
                    ) : (
                        <span className="text-[var(--text-secondary)]">当前渠道未开放样片成片分辨率</span>
                    )}
                </div>
            ) : null}
        </div>
    );
}
