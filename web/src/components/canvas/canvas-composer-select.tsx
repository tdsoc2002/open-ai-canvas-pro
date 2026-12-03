import { Select, type SelectProps } from "@/components/ui/base/select";
import { ChevronDown, type IconComponent } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

type CanvasComposerSelectProps<Value extends string> = Omit<SelectProps<Value>, "size" | "appearance" | "variant" | "prefix" | "suffixIcon"> & {
    icon: IconComponent;
    ariaLabel: string;
};

export function CanvasComposerSelect<Value extends string>({ icon: Icon, className, ...props }: CanvasComposerSelectProps<Value>) {
    return (
        <Select<Value>
            {...props}
            className={cn("canvas-node-composer-select", className)}
            size="sm"
            appearance="field"
            variant="borderless"
            prefix={<Icon className="canvas-node-composer-control-icon" aria-hidden />}
            suffixIcon={<ChevronDown className="canvas-node-composer-control-chevron" aria-hidden />}
        />
    );
}
