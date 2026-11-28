import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import type { TeamRoomSummary } from "./TeamRoomsPage";
import { badgeText } from "../../shared/badge-count";

export function SidebarChannelsView({ rooms, query }: { rooms: TeamRoomSummary[]; query: string }) {
  const { dispatch } = useStore();
  return (
          <div className="space-y-1 py-1">
            <button type="button" onClick={() => dispatch({ type: "showTeamRooms", kind: "channel" })}
              className="w-full rounded-lg px-3 py-2 text-left text-sm font-medium text-accent hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent">
              {t("sidebar.view.channels")}
            </button>
            {rooms.filter(room => room.kind === "channel" && !room.archived && room.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(room => (
              <button key={room.id} type="button" onClick={() => dispatch({ type: "showTeamRooms", kind: "channel", roomId: room.id })}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink hover:bg-raised focus-visible:ring-2 focus-visible:ring-accent">
                <span className="min-w-0 flex-1 truncate">{room.title}</span>
                {room.unread > 0 && <span className="rounded-full bg-accent/15 px-2 text-xs font-semibold text-accent">{badgeText(room.unread)}</span>}
              </button>
            ))}
          </div>
  );
}
