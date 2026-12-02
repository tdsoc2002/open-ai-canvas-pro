import { useEffect, useState } from "react";
import { Bot, Camera, Cat, CircleUserRound, Clapperboard, Rabbit, Rocket, Sparkles, type IconComponent } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { isDefaultUserAvatarID, type DefaultUserAvatarID } from "@/lib/default-user-avatars";
import { resolveUserAvatarURL } from "@/lib/user-avatar-url";
import { apiBaseURL } from "@/services/api/request";
import type { LocalUser } from "@/stores/use-user-store";

const defaultAvatarIcons: Record<DefaultUserAvatarID, IconComponent> = {
    person: CircleUserRound,
    director: Clapperboard,
    camera: Camera,
    cat: Cat,
    rabbit: Rabbit,
    robot: Bot,
    rocket: Rocket,
    sparkles: Sparkles,
};

export function UserAvatar({ user, className, iconClassName, personFallback }: { user: LocalUser; className?: string; iconClassName?: string; personFallback?: string }) {
    const [failed, setFailed] = useState(false);
    const avatarUrl = user.avatarMode === "default" ? "" : resolveUserAvatarURL(user.avatarUrl, apiBaseURL);
    const defaultAvatarID = isDefaultUserAvatarID(user.avatarPreset) ? user.avatarPreset : "person";
    const DefaultAvatarIcon = defaultAvatarIcons[defaultAvatarID];
    const fallback = defaultAvatarID === "person" && personFallback ? <span aria-hidden>{personFallback}</span> : <DefaultAvatarIcon className={cn("size-full", iconClassName)} aria-hidden />;

    useEffect(() => setFailed(false), [avatarUrl]);

    // 结构保持 button > span > svg：占位图标自动复用顶栏图标按钮的 18px/1.8 描边与配色合同；默认不套圆角容器，hover 由按钮背景反馈。
    return (
        <span className={cn("grid shrink-0 place-items-center overflow-hidden", className)}>
            {avatarUrl && !failed ? <img src={avatarUrl} alt="" referrerPolicy="no-referrer" className="size-full object-cover" onError={() => setFailed(true)} /> : fallback}
        </span>
    );
}
