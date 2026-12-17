import { videoProfileForOperation, type VideoCapabilityConfig } from "@/lib/model-capabilities";
import type { ReferenceImage } from "@/types/image";

type Role = NonNullable<ReferenceImage["role"]>;

export function videoImageRolesForModel(profile: VideoCapabilityConfig) {
    const roles: Role[] = [];
    const reference = profile.modeLimits?.reference_to_video?.inputRoles;
    if (profile.operations.includes("reference_to_video") && videoProfileForOperation(profile, "reference_to_video").references.maxImages > 0 && (!reference || reference.includes("reference_image") || reference.includes("refer_image"))) {
        roles.push("reference");
    }
    const frames = profile.modeLimits?.image_to_video?.inputRoles;
    const maxImages = videoProfileForOperation(profile, "image_to_video").references.maxImages;
    if (profile.operations.includes("image_to_video") && maxImages > 0) {
        if (!frames || frames.includes("first_frame")) roles.push("first_frame");
        const modes = profile.tack2ai?.modes;
        if (maxImages > 1 && (!frames || frames.includes("last_frame")) && (!modes?.length || modes.includes("first_last_frame"))) roles.push("last_frame");
    }
    return roles;
}

export function videoImageRoleIssue(profile: VideoCapabilityConfig, images: readonly { role?: string }[]) {
    if (!images.length) return "";
    const allowed = videoImageRolesForModel(profile);
    if (!allowed.length) return "当前模型不接受图片，请移除图片或切换模型。";
    const invalid = images.find((image) => !allowed.some((role) => role === (image.role ?? "reference")));
    if (!invalid) return "";
    const label = invalid.role === "first_frame" ? "首帧" : invalid.role === "last_frame" ? "尾帧" : "普通参考图";
    return `当前模型不支持${label}，请点击图片上的「选用途」调整或切换模型。`;
}
