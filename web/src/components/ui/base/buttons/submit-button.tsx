import { Button, type ButtonProps } from "antd";
import { Send } from "lucide-react";

type SubmitButtonProps = Omit<ButtonProps, "children" | "icon" | "shape" | "type" | "aria-label"> & { label?: string };

export function SubmitButton({ label = "Submit", disabled, title = disabled ? undefined : label, ...props }: SubmitButtonProps) {
    return <Button {...props} data-slot="submit-button" type="primary" shape="circle" icon={<Send aria-hidden />} disabled={disabled} aria-label={label} title={title} />;
}
