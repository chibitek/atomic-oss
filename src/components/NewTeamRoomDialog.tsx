import { useState } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { Modal, teamRoomError, button, primary } from "./TeamRoomsPage";

export function NewRoomDialog({ kind = "room", onClose, onCreated }: { kind?: "room" | "channel"; onClose: () => void; onCreated: (roomId: string) => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { roomId } = await api<{ roomId: string }>("/api/team-rooms", { method: "POST", body: JSON.stringify({ title, kind }) });
      onCreated(roomId);
    } catch (cause) {
      setError(teamRoomError(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t(kind === "channel" ? "channels.new" : "teamRooms.new.title")}  onClose={onClose}>
      <label className="block text-[12px] text-ink-secondary" htmlFor="team-room-title">{t("teamRooms.new.nameLabel")}</label>
      <input id="team-room-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && title.trim()) void create(); }}
        className="mt-1 w-full rounded-lg border border-hairline/60 bg-app px-3 py-2 text-[13px]" placeholder={t("teamRooms.new.namePlaceholder")} />
      <p className="mt-2 text-[12px] text-ink-secondary">{t(kind === "channel" ? "channels.intro" : "teamRooms.new.hint")}</p>
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className={button} onClick={onClose}>{t("common.cancel")}</button>
        <button className={primary} disabled={busy || !title.trim()} onClick={() => void create()}>{t("teamRooms.new.create")}</button>
      </div>
    </Modal>
  );
}

