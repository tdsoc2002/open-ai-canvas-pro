import { teamIdFromPath } from "./team-query-keys";

export const workspaceTeamId = typeof window === "undefined" ? undefined : teamIdFromPath(window.location?.pathname || "");

export type WorkspaceKind = "personal" | "team";

/**
 * 工作区适配层。页面只读取当前作用域，不再自行解析团队路径或拼接团队 API。
 * 账户、成员和素材相关的特殊处理由调用方通过 isTeam 交给对应边界服务完成。
 */
export const workspaceContext = {
    get kind(): WorkspaceKind {
        return workspaceTeamId ? "team" : "personal";
    },
    get isTeam() {
        return Boolean(workspaceTeamId);
    },
    get teamId() {
        return workspaceTeamId;
    },
    path(path: string) {
        return workspacePath(path, workspaceTeamId);
    },
    apiPath(path: string, method = "get") {
        return workspaceApiPath(path, workspaceTeamId, method);
    },
};

export function workspacePath(path: string, teamId = workspaceTeamId) {
    return teamId ? `/teams/${encodeURIComponent(teamId)}${path}` : path;
}

export function workspacePagePath(pathname: string) {
    return pathname.replace(/^\/teams\/[^/]+(?=\/|$)/, "") || "/";
}

export function workspaceApiPath(path: string, teamId = workspaceTeamId, method = "get") {
    if (!teamId || /^\/(?:teams|team-invitations|team-codes|auth|site-traffic|diagnostics|feedbacks)(?:\/|$)/.test(path)) return path;
    if (method.toLowerCase() === "get" && /^\/(?:features|(?:public\/)?appearance|model-catalog|channels\/system|announcements|settings\/prompt-templates|plugins(?:\/catalog|\/status)?|workbench\/tools|skills\/curation)(?:\?|$)/.test(path)) return path;
    if (method.toLowerCase() === "get" && /^\/(?:pose-library\/poses|official-assets(?:\/[^/?]+(?:\/reference)?)?)(?:\?|$)/.test(path)) return path;
    if (method.toLowerCase() === "post" && (path === "/model-catalog/quote" || path === "/pose-library/use")) return workspacePath(`/workspace${path}`, teamId);
    if (method.toLowerCase() === "post" && /^\/models\/[^/]+\/quote$/.test(path)) return path;
    if (method.toLowerCase() === "get" && /^\/tools(?:\/\d+)?(?:\?|$)/.test(path)) return workspacePath(`/workspace${path}`, teamId);
    if (/^\/skills(?:\/|\?|$)/.test(path)) return workspacePath(`/workspace${path}`, teamId);
    if (/^\/agent\/(?:capabilities|profile|conversations|runs|skills\/usage)(?:\/|\?|$)/.test(path)) return workspacePath(`/workspace${path}`, teamId);
    if (/^\/(?:canvas-projects|canvas-folders|creation-conversations|creation-runs|projects|dramas|characters|style-profiles|voice-profiles|user-data|assets|asset-folders|resources|tasks|workbench\/tasks)(?:\/|\?|$)/.test(path))
        return workspacePath(`/workspace${path}`, teamId);
    // 未声明专属归属关系的接口沿用全局路径，确保新功能默认复用个人与团队能力。
    return path;
}

export function isSpatialWorkbenchPath(pathname: string) {
    // 画布列表属于用户工作台，只有具体画布编辑器与运营后台保留各自现有视觉契约。
    const canvasEditor = /^\/canvas\/[^/]+(?:\/|$)/.test(workspacePagePath(pathname));
    return !canvasEditor && !pathname.startsWith("/admin");
}
