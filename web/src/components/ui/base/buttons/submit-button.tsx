import { FireFilled } from "@ant-design/icons";
import { Button, type ButtonProps } from "antd";
import { Send } from "@/components/ui/icons";

type SubmitButtonProps = Omit<ButtonProps, "icon" | "type" | "aria-label"> & { label?: string; cost?: string; costIcon?: ButtonProps["icon"]; costPending?: boolean };

export function SubmitButton({ label = "Submit", cost, costIcon, costPending = false, children, disabled, shape, title = disabled ? undefined : label, ...props }: SubmitButtonProps) {
    const showCost = costPending || cost !== undefined;
    const icon = !showCost && children == null ? <Send aria-hidden /> : undefined;
    const buttonShape = shape ?? (showCost || children != null ? "default" : "circle");
    return (
        <Button {...props} data-slot="submit-button" type="primary" shape={buttonShape} icon={icon} disabled={disabled} aria-label={label} title={title}>
            {showCost ? (
                <span className="inline-flex items-center gap-[var(--button-gap)]">
                    <span className="ant-btn-icon -ms-0.5 inline-flex items-center">{costIcon ?? <FireFilled data-slot="submit-cost-icon" aria-hidden />}</span>
                    {children != null ? <span>{children}</span> : null}
                    <span className="tabular-nums" data-slot="submit-cost">
                        {costPending ? (
                            <span className="inline-block size-3 rounded-full border-[1.5px] border-current border-t-transparent motion-safe:animate-spin" data-slot="submit-cost-spinner" aria-hidden />
                        ) : (
                            cost
                        )}
                    </span>
                </span>
            ) : (
                children
            )}
        </Button>
    );
}
