export const RUNNINGHUB_PLUGIN_ID = "runninghub-workflow-provider";

export type WorkflowProvider = "runninghub";

export function workflowPluginId(provider: WorkflowProvider) {
    return RUNNINGHUB_PLUGIN_ID;
}

export function workflowProviderPluginEnabled(statuses: Record<string, string>, provider: WorkflowProvider) {
    return statuses[workflowPluginId(provider)] === "enabled";
}
