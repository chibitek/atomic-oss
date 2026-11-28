import { Pin, PinOff } from "lucide-react";
import { useStore, type Group, type Message } from "@/state/store";
import { t } from "@/lib/i18n";

/** Pin toggle for one room message — one pin per room, patchGroup path. */
export function PinToggle({ group, message }: { group: Group; message: Message }) {
  const { dispatch } = useStore();
  if (window.ogb?.remoteClient?.active) return null;
  const pinned = group.pinnedMessageId === message.id;
  return (
    <button
      onClick={() =>
        dispatch({
          type: "patchGroup",
          groupId: group.id,
          patch: { pinnedMessageId: pinned ? "" : message.id },
        })
      }
      aria-label={pinned ? t("chat.unpinMessage") : t("chat.pinMessage")}
      className="rounded-md p-1.5 text-ink-secondary opacity-0 transition-opacity hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
      title={pinned ? t("chat.unpinHint") : t("room.pinHint")}
    >
      {pinned ? <PinOff size={14} /> : <Pin size={14} />}
    </button>
  );
}

