import { ChevronRight, Eye, FileText, LayoutGrid, Pencil, RotateCw, SlidersHorizontal, Sparkles, SquarePlus, type IconProps } from "@/components/ui/icons";
import type { AgentToolCategory } from "@/lib/canvas/agent-tool-presentation";

type GlyphProps = IconProps;

const glyphDefaults = { size: "1em", strokeWidth: 1.6 } as const;

export function AgentThinkGlyph(props: GlyphProps) {
    return <Sparkles {...glyphDefaults} {...props} />;
}

export function AgentInventoryGlyph(props: GlyphProps) {
    return <LayoutGrid {...glyphDefaults} {...props} />;
}

export function AgentDocumentGlyph(props: GlyphProps) {
    return <FileText {...glyphDefaults} {...props} />;
}

export function AgentVisionGlyph(props: GlyphProps) {
    return <Eye {...glyphDefaults} {...props} />;
}

export function AgentCreateGlyph(props: GlyphProps) {
    return <SquarePlus {...glyphDefaults} {...props} />;
}

export function AgentEditGlyph(props: GlyphProps) {
    return <Pencil {...glyphDefaults} {...props} />;
}

export function AgentOtherGlyph(props: GlyphProps) {
    return <SlidersHorizontal {...glyphDefaults} {...props} />;
}

export function AgentRetryGlyph(props: GlyphProps) {
    return <RotateCw {...glyphDefaults} {...props} />;
}

export function AgentChevronGlyph(props: GlyphProps) {
    return <ChevronRight {...glyphDefaults} {...props} />;
}

export function agentActivityGlyph(category: AgentToolCategory, options: { canvasInventory?: boolean; retry?: boolean } = {}) {
    if (options.retry) return <AgentRetryGlyph />;
    if (category === "vision") return <AgentVisionGlyph />;
    if (category === "read") return options.canvasInventory ? <AgentInventoryGlyph /> : <AgentDocumentGlyph />;
    if (category === "create") return <AgentCreateGlyph />;
    if (category === "operate") return <AgentEditGlyph />;
    return <AgentOtherGlyph />;
}
