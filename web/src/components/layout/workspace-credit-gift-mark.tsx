import { Gift } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { useThemePack } from "@/themes/use-theme-pack";

export function WorkspaceCreditGiftMark({ className }: { className?: string }) {
    const ThemeMark = useThemePack()?.creditMark;
    if (ThemeMark) return <ThemeMark className={className} />;

    return (
        <span className={cn("app-workspace-credit-gift", className)} aria-hidden="true">
            <Gift />
        </span>
    );
}
