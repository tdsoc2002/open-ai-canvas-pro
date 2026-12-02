import { Button, type ButtonProps } from "antd";
import { Send } from "@/components/ui/icons";

type SubmitButtonProps = Omit<ButtonProps, "children" | "icon" | "type" | "aria-label"> & { label?: string };

export function SubmitButton({ label = "Submit", disabled, shape = "circle", title = disabled ? undefined : label, ...props }: SubmitButtonProps) {
    return <Button {...props} data-slot="submit-button" type="primary" shape={shape} icon={<Send aria-hidden />} disabled={disabled} aria-label={label} title={title} />;
}
