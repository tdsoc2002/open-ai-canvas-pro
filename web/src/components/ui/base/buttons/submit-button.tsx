import type { ReactNode } from "react";
import { Button, type ButtonProps } from "antd";
import { ArrowUp, FlameFilled } from "@/components/ui/icons";

type SubmitCostBadgeProps = {
    cost?: string;
    costIcon?: ReactNode;
    costPending?: boolean;
    title?: string;
};

export function SubmitCostBadge({ cost, costIcon, costPending = false, title }: SubmitCostBadgeProps) {
    if (!costPending && cost === undefined) return null;
    return (
        <span className="submit-cost-badge" data-slot="submit-cost-badge" title={title}>
            <span className="submit-cost-badge-icon" aria-hidden="true">
                {costIcon ?? <FlameFilled data-slot="submit-cost-icon" aria-hidden />}
            </span>
            <span className="tabular-nums" data-slot="submit-cost">
                {costPending ? <span className="inline-block size-3 rounded-full border-[1.5px] border-current border-t-transparent motion-safe:animate-spin" data-slot="submit-cost-spinner" aria-hidden /> : cost}
            </span>
        </span>
    );
}

type SubmitButtonProps = Omit<ButtonProps, "icon" | "type" | "aria-label"> & {
    label?: string;
    cost?: string;
    costIcon?: ReactNode;
    costPending?: boolean;
    costTitle?: string;
    buttonOverlay?: ReactNode;
};

export function SubmitButton({ label = "Submit", cost, costIcon, costPending = false, costTitle, buttonOverlay, children, disabled, shape = "default", title = disabled ? undefined : label, ...props }: SubmitButtonProps) {
    const showCost = costPending || cost !== undefined;
    const icon = children == null ? <ArrowUp aria-hidden /> : undefined;
    const button = (
        <Button {...props} data-slot="submit-button" type="primary" shape={shape} icon={icon} disabled={disabled} aria-label={label} title={title}>
            {children}
        </Button>
    );
    const wrappedButton = buttonOverlay ? (
        <span className="relative inline-flex">
            {button}
            {buttonOverlay}
        </span>
    ) : (
        button
    );
    if (!showCost) return wrappedButton;
    return (
        <div className="submit-button-group" data-slot="submit-button-group">
            <SubmitCostBadge cost={cost} costIcon={costIcon} costPending={costPending} title={costTitle ?? title} />
            {wrappedButton}
        </div>
    );
}
