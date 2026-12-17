import { Dropdown } from "antd";
import { ChevronDown } from "@/components/ui/icons";
import type { VideoCapabilityConfig } from "@/lib/model-capabilities";
import { videoImageRolesForModel } from "@/lib/video-image-roles";
import type { ReferenceImage } from "@/types/image";

type Role = NonNullable<ReferenceImage["role"]>;
const labels = { reference: "参考", first_frame: "首帧", last_frame: "尾帧" };

type Props = { profile: VideoCapabilityConfig; role?: Role; className: string; disabled?: boolean; onChange: (role: Role) => void };

export function VideoImageRolePicker({ profile, role = "reference", className, disabled, onChange }: Props) {
    const roles = videoImageRolesForModel(profile);
    const valid = roles.includes(role);
    const label = valid ? labels[role] : "选用途";
    if (!roles.length) return <span className={className}>不支持</span>;
    if (valid && roles.length === 1) return <span className={className}>{labels[role]}</span>;
    return (
        <Dropdown
            trigger={["click"]}
            disabled={disabled}
            menu={{
                selectable: true,
                selectedKeys: valid ? [role] : [],
                items: roles.map((key) => ({ key, label: key === "reference" ? "作为参考图" : `作为${labels[key]}` })),
                onClick: ({ key }) => onChange(key as Role),
            }}
        >
            <button type="button" className={className} disabled={disabled} onPointerDown={(event) => event.stopPropagation()} aria-label={`素材用途：${label}，点击更改`}>
                {label}
                <ChevronDown size={12} />
            </button>
        </Dropdown>
    );
}
