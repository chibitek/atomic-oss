import { humanizeServerName, humanizeToolName, mcpToolRefFromLabel } from "../../shared/mcp-tool-ref";
import { cn } from "@/lib/cn";
import { useMcpServerNames } from "@/lib/mcp-servers";

// Servers Atomic ships by default get their own mark and name; the icons are
// bundled so a transcript never fetches anything to draw a row.
const KNOWN_SERVERS: Record<string, { label: string; icon?: string }> = {
  mochii: { label: "Mochii", icon: "/mcp/mochii.png" },
  nexus: { label: "Nexus" },
};

/** Claude Code's shape needs no server list, so a row still reads well
 * before the list loads or after a server is removed. */
const CLAUDE_SHAPE = /^mcp__(.+?)__(.+)$/;

export function mcpToolDisplay(name: string, servers: readonly string[]): { server: string; serverLabel: string; toolLabel: string; icon?: string } | null {
  const ref = mcpToolRefFromLabel(name, servers) ?? (() => {
    const match = CLAUDE_SHAPE.exec(name.trim());
    return match ? { server: match[1]!, tool: match[2]! } : null;
  })();
  if (!ref) return null;
  const known = KNOWN_SERVERS[ref.server.toLowerCase()];
  return {
    server: ref.server,
    serverLabel: known?.label ?? humanizeServerName(ref.server),
    toolLabel: humanizeToolName(ref.tool),
    ...(known?.icon ? { icon: known.icon } : {}),
  };
}

export function useMcpToolDisplay(name: string) {
  return mcpToolDisplay(name, useMcpServerNames());
}

export function McpServerMark({ label, icon, className }: { label: string; icon?: string; className?: string }) {
  if (icon) return <img src={icon} alt="" aria-hidden="true" className={cn("size-4 shrink-0 rounded-[4px] object-contain", className)} />;
  return (
    <span aria-hidden="true" className={cn("flex size-4 shrink-0 items-center justify-center rounded-[4px] bg-accent text-[9px] font-semibold text-white", className)}>
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}
