import type { ChannelWebsite } from "@/services/api/channel-websites";
import type { ModelChannel } from "@/stores/use-config-store";

export type ChannelCategory = "all" | "text" | "video" | "image";
export const channelCategories: { value: ChannelCategory; label: string }[] = [
    { value: "all", label: "全部" },
    { value: "text", label: "文本" },
    { value: "video", label: "视频" },
    { value: "image", label: "图片" },
];
export function normalizeChannelCategory(value: string | null): ChannelCategory {
    return value === "text" || value === "video" || value === "image" ? value : "all";
}

export function openChannelWorkspace(channelId: string) {
    return { view: "", website: "", channel: channelId, filter: "", status: "all" as const, category: "all" as const };
}

export function selectChannelWorkspace(channels: ModelChannel[], keyword: string, status: "all" | "enabled" | "disabled", selectedChannelId: string | null, category: ChannelCategory = "all", websites: ChannelWebsite[] = []) {
    const query = keyword.trim().toLowerCase();
    const matchedSites = new Set(websites.filter((site) => `${site.name} ${site.baseUrl}`.toLowerCase().includes(query)).map((site) => site.id));
    const visibleChannels = channels.filter((channel) => {
        const matchesKeyword = (channel.websiteId && matchedSites.has(channel.websiteId)) || `${channel.name} ${channel.baseUrl}`.toLowerCase().includes(query);
        return matchesKeyword && (status === "all" || (channel.enabled !== false) === (status === "enabled")) && (category === "all" || channel.capabilities?.includes(category));
    });
    const sitesWithVisibleChannels = new Set(visibleChannels.map((channel) => channel.websiteId));
    return {
        visibleChannels,
        visibleWebsites: websites.filter((site) => sitesWithVisibleChannels.has(site.id) || (status === "all" && category === "all" && matchedSites.has(site.id))),
        selectedChannel: visibleChannels.find((channel) => channel.id === selectedChannelId) || visibleChannels[0],
    };
}
