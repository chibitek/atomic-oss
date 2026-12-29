import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { Hash } from "lucide-react";
import { cn } from "@/lib/cn";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import type { TeamRoomSummary } from "./TeamRoomsPage";
import { badgeText } from "../../shared/badge-count";

export function SidebarChannelsView({ rooms, query, density = "comfortable" }: { rooms: TeamRoomSummary[]; query: string; density?: SidebarDensity }) {
  const { dispatch } = useStore();
  // Avatars-only rail is 80px wide: the word "Channels" cannot fit with the
  // expanded padding, which pushed a horizontal scrollbar into the view.
  // The rail convention is an icon-only button with the label on hover.
  const iconOnly = density === "icons";
  const channelsLabel = t("sidebar.view.channels");
  return (
          <div className="space-y-1 py-1">
            <button type="button" onClick={() => dispatch({ type: "showTeamRooms", kind: "channel" })}
              title={iconOnly ? channelsLabel : undefined}
              aria-label={iconOnly ? channelsLabel : undefined}
              className={cn(
                "flex w-full items-center rounded-lg py-2 text-sm font-medium text-accent hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent",
                iconOnly ? "justify-center px-2" : "px-3 text-left",
              )}>
              {iconOnly ? <Hash size={20} /> : channelsLabel}
            </button>
            {rooms.filter(room => room.kind === "channel" && !room.archived && room.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(room => (
              <button key={room.id} type="button" onClick={() => dispatch({ type: "showTeamRooms", kind: "channel", roomId: room.id })}
                title={iconOnly ? room.title : undefined}
                aria-label={iconOnly ? room.title : undefined}
                className={cn(
                  "flex w-full items-center rounded-lg text-sm text-ink hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent",
                  iconOnly ? "justify-center px-2 py-1.5" : "gap-2 px-3 py-2 text-left",
                )}>
                <span className={cn("min-w-0 truncate", iconOnly ? "text-center" : "flex-1")}>{room.title}</span>
                {room.unread > 0 && <span className="rounded-full bg-accent/15 px-2 text-xs font-semibold text-accent">{badgeText(room.unread)}</span>}
              </button>
            ))}
          </div>
  );
}
