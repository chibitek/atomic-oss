// The shared message box, in a Channel or Team Room.
import { useMemo, useState } from "react";

import { type ComposerChannel } from "@/lib/composer-channel";
import { stillOpen } from "@/lib/composer-goal";
import { t } from "@/lib/i18n";
import { api } from "@/lib/api-client";
import { currentTaskBot, useStore } from "@/state/store";
import { addressedBots } from "../../shared/room-conversation";
import { Composer } from "./Composer";
import { teamRoomError, type TeamRoomDetail } from "./TeamRoomsPage";

export function RoomComposer({ room, onError, onSent }: { room: TeamRoomDetail; onError: (message: string | null) => void; onSent: () => Promise<void> }) {
  const [draft, setDraft] = useState("");
  // The Chibis this draft would reach, tagged or not: the rule the server
  // applies when it posts, so the person sees who is listening.
  const reaches = useMemo(() => {
    const ids = addressedBots({ body: draft, authorUserId: room.me, now: Date.now(), bots: room.bots, people: room.members, messages: room.messages });
    return room.bots.filter((bot) => ids.includes(bot.id));
  }, [draft, room]);
  const { state } = useStore();
  const own = room.bots.find((bot) => bot.localBotId && bot.localThreadId);
  const ownBot = own && state.bots.find((bot) => bot.id === own.localBotId);
  const mine = ownBot?.tasks?.some((task) => task.threadId === own?.localThreadId) ? currentTaskBot(ownBot, own!.localThreadId!) : undefined;
  const send: ComposerChannel["send"] = (body, sendId, failed) => {
    onError(null);
    void api(`/api/team-rooms/${room.id}/messages`, { method: "POST", body: JSON.stringify({ body, clientMsgId: sendId }) })
      .then(onSent)
      .catch((cause) => { failed(); onError(teamRoomError(cause)); });
  };
  return (
    <>
      {room.crossCompany && reaches.some((bot) => bot.isMine) && <p className="mb-2 px-5 text-[12px] text-warning">{t("teamRooms.composer.ownBotVisible")}</p>}
      <Composer channel={{
        id: room.id, name: room.title, people: room.members, bots: room.bots, mine, goalRun: mine && stillOpen(own?.goalRun), send, onText: setDraft,
        placeholder: reaches.length ? t("composer.placeholder.bot", { name: reaches.map((bot) => bot.displayName).join(", ") }) : t("teamRooms.composer.placeholder"),
      }} />
    </>
  );
}
