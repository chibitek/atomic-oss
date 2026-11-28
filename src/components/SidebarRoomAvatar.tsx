import { Users } from "lucide-react";
import type { Bot } from "@/state/store";
import { cn } from "@/lib/cn";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { BotAvatar } from "./Avatar";

/** A small member stack identifies a group without turning it into a card.
 * Rows size it by density; the Chats view's pinned grid and conversation
 * rows pass an explicit size and get the same stack, scaled. */
export function StackedMauses({ members, density = "comfortable", size }: { members: Bot[]; density?: SidebarDensity; size?: number }) {
  const iconOnly = density === "icons";
  const slotSize = size ? undefined : iconOnly ? "size-12" : density === "compact" ? "size-7" : "size-8";
  const slotStyle = size ? { width: size, height: size } : undefined;
  const singleSize = size ?? (iconOnly ? 44 : density === "compact" ? 26 : 32);
  if (members.length <= 1) {
    const b = members[0];
    return (
      <div className={cn("flex shrink-0 items-center justify-center", slotSize)} style={slotStyle}>
        {b ? <BotAvatar bot={b} state="happy" size={singleSize} animated={false} /> : <Users size={size ? Math.round(size * 0.45) : 24} className="text-ink-secondary" />}
      </div>
    );
  }
  const shown = members.slice(0, 2);
  const extra = members.length - shown.length;
  const memberSize = size ? Math.round(size * 0.58) : iconOnly ? 30 : 20;
  const badgeSize = size ? Math.max(16, Math.round(size * 0.34)) : undefined;
  return (
    <div className={cn("flex shrink-0 items-center justify-center", slotSize)} style={slotStyle}>
      <div className={cn("flex items-center", size ? "-space-x-3" : "-space-x-2.5")}>
        {shown.map((b) => (
          <BotAvatar key={b.id} bot={b} state="happy" size={memberSize} animated={false} />
        ))}
        {extra > 0 && (
          <span
            className={cn(
              "z-10 flex items-center justify-center rounded-full border border-hairline/40 bg-raised font-medium text-ink-secondary",
              !badgeSize && "size-4 text-[9px]",
            )}
            style={badgeSize ? { width: badgeSize, height: badgeSize, fontSize: Math.round(badgeSize * 0.55) } : undefined}
          >
            +{extra}
          </span>
        )}
      </div>
    </div>
  );
}
