export const workspaceWorkbenches = [
    { kind: "image", id: "toolbox-image", path: "/toolbox/image", feature: "imageWorkbenchEnabled", labelKey: "nav.sidebar.toolboxImage" },
    { kind: "video", id: "toolbox-video", path: "/toolbox/video", feature: "videoWorkbenchEnabled", labelKey: "nav.sidebar.toolboxVideo" },
] as const;

type WorkbenchFeature = (typeof workspaceWorkbenches)[number]["feature"];

export function availableWorkspaceWorkbenches(features: Record<WorkbenchFeature, boolean>, creditsAvailable = true) {
    return creditsAvailable ? workspaceWorkbenches.filter(({ feature }) => features[feature]) : [];
}
