import { NewRoomDialog } from "./NewTeamRoomDialog";
// Team Rooms (docs/chibitek/team-room-plan.md): rooms shared with people at
// other installs, each bringing their own bots. Desktop UI for v1: the list,
// a room, invite links, the join preview, "Add my bot" and "What my bot may
// share in this room". The server does the rules (server/team-rooms/); this
// renders them.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Bot as BotIcon, Copy, Link2, LogOut, MessageSquarePlus, Save, Send, Settings2, Users, X } from "lucide-react";
import { badgeText } from "../../shared/badge-count";
import { cn } from "@/lib/cn";
import { isPrimaryBot } from "../../shared/primary-bot";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api, ApiError, useStore } from "@/state/store";

// ── Wire shapes (server/team-rooms/service.ts) ─────────────────────────

export type ShareKey = "tasks" | "freeBusy" | "memories" | "accounts" | "files";
export const SHARE_KEYS: ShareKey[] = ["tasks", "freeBusy", "memories", "accounts", "files"];

export interface TeamRoomSummary { kind?: "room" | "channel"; id: string; title: string; isOwner: boolean; crossCompany: boolean; companies: string[]; unread: number; archived: boolean; lastMessageAt: string | null }
export interface TeamRoomDetail extends TeamRoomSummary {
  me: string;
  members: { userId: string; name: string; company: string; role: "owner" | "member"; isMe: boolean }[];
  bots: { id: string; displayName: string; botName: string; ownerUserId: string; ownerName: string; isMine: boolean; localBotId: string | null; available: boolean; share: Record<ShareKey, boolean>; dailyTurnCap: number }[];
  messages: { id: string; seq: number; kind: "human" | "bot" | "system"; author: string; authorUserId: string | null; botId: string | null; body: string; at: string; mentions: string[]; imported: boolean; mine: boolean; turnStatus?: string }[];
  approvals: { id: string; botId: string; summary: string; approverName: string; isMine: boolean }[];
  pendingTurns: { id: string; botId: string; status: string }[];
}
type Status = { state: "signed_out" } | { state: "error"; code: string; message: string } | { state: "ready"; userId: string; name: string; company: string | null };
interface ListResponse { enabled: boolean; status?: Status; rooms?: TeamRoomSummary[] }
interface Preview { room: { id: string; title: string }; invited_by: string | null; members: { name: string; company: string | null; role: string }[]; bots: { id: string; name: string }[]; cross_company: boolean; companies: string[]; can_join: boolean; code?: string; reason?: string }
interface InviteRow { id: string; expires_at: string; max_uses: number | null; uses: number; revoked_at: string | null; created_at: string }

/** A refusal, in the person's language when we know the code. */
export function teamRoomError(error: unknown): string {
  const code = error instanceof ApiError && error.body && typeof error.body === "object" ? (error.body as { code?: unknown }).code : undefined;
  const key = typeof code === "string" ? `teamRooms.error.${code}` as LocaleKey : null;
  const translated = key ? t(key) as string | undefined : undefined;
  if (translated) return translated;
  return error instanceof Error ? error.message : String(error);
}

/** Is the feature on, and who is signed in. Shared by the sidebar and Share. */
export function useTeamRoomsStatus(): { enabled: boolean; status: Status | null; rooms: TeamRoomSummary[]; refresh: () => Promise<void> } {
  const { state } = useStore();
  const [value, setValue] = useState<ListResponse>({ enabled: false });
  const refresh = useCallback(async () => {
    try { setValue(await api<ListResponse>("/api/team-rooms")); } catch { setValue({ enabled: false }); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh, state.teamRooms.version]);
  return { enabled: value.enabled, status: value.status ?? null, rooms: value.rooms ?? [], refresh };
}

// ── Small pieces ────────────────────────────────────────────────────────

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); opener?.focus(); };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cn("max-h-[85vh] w-full overflow-y-auto rounded-2xl border border-hairline/60 bg-panel p-5 text-ink shadow-2xl", wide ? "max-w-xl" : "max-w-md")}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <button aria-label={t("common.close")} onClick={onClose} className="rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Shown whenever a room has people from more than one company. It has no
 * close button on purpose (plan 3.3 item 3). */
export function CrossCompanyBanner({ companies }: { companies: string[] }) {
  return (
    <div role="note" className="flex items-start gap-2 border-b border-warning/30 bg-warning/10 px-5 py-2 text-[12px] text-ink">
      <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" />
      <span>{t("teamRooms.banner.crossCompany", { companies: companies.join(", ") })}</span>
    </div>
  );
}

export const button = "inline-flex items-center gap-1.5 rounded-lg border border-hairline/60 bg-panel px-3 py-1.5 text-[12px] font-medium hover:bg-control disabled:opacity-50";
export const primary = "inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50";

// ── Dialogs ─────────────────────────────────────────────────────────────

/** Share a bot's conversation as a new room: the bot and the conversation's
 * history come along (decision 6: people who join see the history). */
export function ShareThreadDialog({ botId, threadId, defaultTitle, onClose, onShared }: { botId: string; threadId: string; defaultTitle: string; onClose: () => void; onShared: (roomId: string) => void }) {
  const [title, setTitle] = useState(defaultTitle.slice(0, 120));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const share = async () => {
    setBusy(true);
    setError(null);
    try {
      const { roomId } = await api<{ roomId: string }>("/api/team-rooms", { method: "POST", body: JSON.stringify({ title, share: { botId, threadId } }) });
      onShared(roomId);
    } catch (cause) {
      setError(teamRoomError(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t("teamRooms.share.title")} onClose={onClose}>
      <label className="block text-[12px] text-ink-secondary" htmlFor="team-room-share-title">{t("teamRooms.new.nameLabel")}</label>
      <input id="team-room-share-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)}
        className="mt-1 w-full rounded-lg border border-hairline/60 bg-app px-3 py-2 text-[13px]" />
      <p className="mt-2 text-[12px] text-ink-secondary">{t("teamRooms.share.hint")}</p>
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className={button} onClick={onClose}>{t("common.cancel")}</button>
        <button className={primary} disabled={busy || !title.trim()} onClick={() => void share()}>{t("teamRooms.share.create")}</button>
      </div>
    </Modal>
  );
}

function InviteDialog({ room, onClose }: { room: TeamRoomDetail; onClose: () => void }) {
  const [expiryDays, setExpiryDays] = useState(7);
  const [maxUses, setMaxUses] = useState<number | null>(10);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [list, setList] = useState<{ invites: InviteRow[]; joined: { inviteId: string; name: string; company: string }[] }>({ invites: [], joined: [] });
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setList(await api(`/api/team-rooms/${room.id}/invites`)); } catch (cause) { setError(teamRoomError(cause)); }
  }, [room.id]);
  useEffect(() => { void load(); }, [load]);
  const create = async () => {
    setError(null);
    try {
      const made = await api<{ link: string }>(`/api/team-rooms/${room.id}/invites`, { method: "POST", body: JSON.stringify({ expiryDays, maxUses }) });
      setLink(made.link);
      setCopied(false);
      await load();
    } catch (cause) {
      setError(teamRoomError(cause));
    }
  };
  const revoke = async (inviteId: string) => {
    try { await api(`/api/team-rooms/invites/${inviteId}`, { method: "DELETE" }); await load(); } catch (cause) { setError(teamRoomError(cause)); }
  };
  const now = Date.now();
  return (
    <Modal title={t("teamRooms.invite.title")} onClose={onClose} wide>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-[12px] text-ink-secondary">{t("teamRooms.invite.expires")}
          <select aria-label={t("teamRooms.invite.expires")} value={expiryDays} onChange={(event) => setExpiryDays(Number(event.target.value))} className="mt-1 block rounded-lg border border-hairline/60 bg-app px-2 py-1.5 text-[13px] text-ink">
            <option value={1}>{t("teamRooms.invite.days1")}</option>
            <option value={7}>{t("teamRooms.invite.days7")}</option>
            <option value={30}>{t("teamRooms.invite.days30")}</option>
          </select>
        </label>
        <label className="text-[12px] text-ink-secondary">{t("teamRooms.invite.uses")}
          <select aria-label={t("teamRooms.invite.uses")} value={maxUses === null ? "unlimited" : String(maxUses)} onChange={(event) => setMaxUses(event.target.value === "unlimited" ? null : Number(event.target.value))} className="mt-1 block rounded-lg border border-hairline/60 bg-app px-2 py-1.5 text-[13px] text-ink">
            <option value="1">{t("teamRooms.invite.usesOne")}</option>
            <option value="10">{t("teamRooms.invite.usesTen")}</option>
            <option value="unlimited">{t("teamRooms.invite.usesUnlimited")}</option>
          </select>
        </label>
        <button className={primary} onClick={() => void create()}><Link2 size={14} />{t("teamRooms.invite.create")}</button>
      </div>
      <p className="mt-3 text-[12px] text-ink-secondary">{t("teamRooms.invite.hint")}</p>
      {link && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-hairline/60 bg-app px-3 py-2">
          <code className="min-w-0 flex-1 truncate text-[12px]">{link}</code>
          <button className={button} onClick={() => { void navigator.clipboard?.writeText(link); setCopied(true); }}><Copy size={13} />{copied ? t("teamRooms.invite.copied") : t("teamRooms.invite.copy")}</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
      <h3 className="mt-5 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">{t("teamRooms.invite.links")}</h3>
      {list.invites.length === 0 && <p className="mt-2 text-[12px] text-ink-secondary">{t("teamRooms.invite.none")}</p>}
      <ul className="mt-2 space-y-2">
        {list.invites.map((invite) => {
          const expired = Date.parse(invite.expires_at) <= now;
          const usedUp = invite.max_uses !== null && invite.uses >= invite.max_uses;
          const state = invite.revoked_at ? t("teamRooms.invite.revoked") : expired ? t("teamRooms.invite.expired") : usedUp ? t("teamRooms.invite.usedUp") : t("teamRooms.invite.active");
          const joined = list.joined.filter((row) => row.inviteId === invite.id);
          return (
            <li key={invite.id} className="rounded-lg border border-hairline/40 px-3 py-2 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <span>{state} · {t("teamRooms.invite.usage", { uses: invite.uses, max: invite.max_uses ?? "∞" })} · {t("teamRooms.invite.until", { date: new Date(invite.expires_at).toLocaleString() })}</span>
                {!invite.revoked_at && !expired && <button className={button} onClick={() => void revoke(invite.id)}>{t("teamRooms.invite.revoke")}</button>}
              </div>
              {joined.length > 0 && <p className="mt-1 text-ink-secondary">{t("teamRooms.invite.joined", { names: joined.map((row) => `${row.name} (${row.company})`).join(", ") })}</p>}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}

export function JoinDialog({ initialLink, onClose, onJoined }: { initialLink: string; onClose: () => void; onJoined: (roomId: string, kind: "room" | "channel") => void }) {
  const [link, setLink] = useState(initialLink);
  const [preview, setPreview] = useState<(Preview & { link: string }) | null>(null);
  const previewRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const look = useCallback(async (value: string) => {
    const request = ++previewRequest.current;
    setError(null);
    setPreview(null);
    if (!value.trim()) return;
    try {
      const result = await api<Preview>("/api/team-rooms/join/preview", { method: "POST", body: JSON.stringify({ link: value }) });
      if (request === previewRequest.current) setPreview({ ...result, link: value });
    } catch (cause) {
      if (request === previewRequest.current) setError(teamRoomError(cause));
    }
  }, []);
  useEffect(() => { if (initialLink) void look(initialLink); }, [initialLink, look]);
  const join = async () => {
    if (!preview?.can_join || preview.link !== link || busy) return;
    setBusy(true);
    try {
      const { roomId, kind } = await api<{ roomId: string; kind: "room" | "channel" }>("/api/team-rooms/join", { method: "POST", body: JSON.stringify({ link: preview.link }) });
      onJoined(roomId, kind);
    } catch (cause) {
      setError(teamRoomError(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={t("teamRooms.join.title")} onClose={onClose} wide>
      <label className="block text-[12px] text-ink-secondary" htmlFor="team-room-link">{t("teamRooms.join.linkLabel")}</label>
      <div className="mt-1 flex gap-2">
        <input id="team-room-link" value={link} disabled={busy} onChange={(event) => { ++previewRequest.current; setLink(event.target.value); setPreview(null); setError(null); }} placeholder="https://auth.example.invalid/atomic/join/…"
          className="min-w-0 flex-1 rounded-lg border border-hairline/60 bg-app px-3 py-2 text-[13px]" />
        <button className={button} disabled={busy} onClick={() => void look(link)}>{t("teamRooms.join.preview")}</button>
      </div>
      {error && <p role="alert" className="mt-3 text-[12px] text-danger">{error}</p>}
      {preview && (
        <div className="mt-4 space-y-3 text-[13px]">
          {preview.cross_company && <div className="-mx-5"><CrossCompanyBanner companies={preview.companies} /></div>}
          <div>
            <div className="text-[15px] font-semibold">{preview.room.title}</div>
            {preview.invited_by && <div className="text-[12px] text-ink-secondary">{t("teamRooms.join.invitedBy", { name: preview.invited_by })}</div>}
          </div>
          <div>
            <div className="text-[12px] font-semibold text-ink-secondary">{t("teamRooms.join.people")}</div>
            <ul className="mt-1 text-[12px]">{preview.members.map((member, index) => <li key={index}>{member.name} · {member.company ?? t("teamRooms.noCompany")}</li>)}</ul>
          </div>
          <div>
            <div className="text-[12px] font-semibold text-ink-secondary">{t("teamRooms.join.bots")}</div>
            <ul className="mt-1 text-[12px]">{preview.bots.length ? preview.bots.map((bot) => <li key={bot.id}>{bot.name}</li>) : <li className="text-ink-secondary">{t("teamRooms.join.noBots")}</li>}</ul>
          </div>
          {!preview.can_join && <p role="alert" className="text-[12px] text-danger">{preview.code ? teamRoomError(new ApiError(preview.reason ?? "", 403, { code: preview.code })) : preview.reason}</p>}
          <div className="flex justify-end gap-2">
            <button className={button} onClick={onClose}>{t("common.cancel")}</button>
            <button className={primary} disabled={!preview.can_join || busy} onClick={() => void join()}>{t("teamRooms.join.join")}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function ShareSettingsDialog({ bot, onClose, onSaved }: { bot: TeamRoomDetail["bots"][number]; onClose: () => void; onSaved: () => void }) {
  const [share, setShare] = useState(bot.share);
  const [cap, setCap] = useState(bot.dailyTurnCap);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await api(`/api/team-rooms/bots/${bot.id}/share`, { method: "PUT", body: JSON.stringify({ share, dailyTurnCap: cap }) });
      onSaved();
    } catch (cause) {
      setError(teamRoomError(cause));
    }
  };
  return (
    <Modal title={t("teamRooms.shareSettings.title", { bot: bot.displayName })} onClose={onClose}>
      <p className="text-[12px] text-ink-secondary">{t("teamRooms.shareSettings.always")}</p>
      <ul className="mt-3 space-y-2">
        {SHARE_KEYS.map((key) => (
          <li key={key}>
            <label className="flex items-center justify-between gap-3 text-[13px]">
              <span>{t(`teamRooms.shareSettings.${key}` as LocaleKey)}</span>
              <input type="checkbox" checked={share[key]} onChange={(event) => setShare({ ...share, [key]: event.target.checked })} />
            </label>
          </li>
        ))}
      </ul>
      <label className="mt-4 flex items-center justify-between gap-3 text-[13px]">
        <span>{t("teamRooms.shareSettings.cap")}</span>
        <input type="number" min={0} max={500} value={cap} onChange={(event) => setCap(Number(event.target.value))} className="w-20 rounded-lg border border-hairline/60 bg-app px-2 py-1 text-[13px]" />
      </label>
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className={button} onClick={onClose}>{t("common.cancel")}</button>
        <button className={primary} onClick={() => void save()}>{t("teamRooms.shareSettings.save")}</button>
      </div>
    </Modal>
  );
}

// ── The room ────────────────────────────────────────────────────────────

const turnLabel = (status: string | undefined, bot: string): string | null => {
  if (status === "queued") return t("teamRooms.turn.queued", { bot });
  if (status === "claimed" || status === "running") return t("teamRooms.turn.running", { bot });
  if (status === "waiting_approval") return t("teamRooms.turn.waiting", { bot });
  return null;
};

function RoomView({ roomId, onLeft }: { roomId: string; onLeft: () => void }) {
  const { state } = useStore();
  const [room, setRoom] = useState<TeamRoomDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dialog, setDialog] = useState<"invite" | "members" | null>(null);
  const [shareBot, setShareBot] = useState<TeamRoomDetail["bots"][number] | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      setRoom(await api<TeamRoomDetail>(`/api/team-rooms/${roomId}`));
      setError(null);
    } catch (cause) {
      setError(teamRoomError(cause));
    }
  }, [roomId]);
  useEffect(() => { void load(); }, [load, state.teamRooms.version]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
    if (room?.unread) void api(`/api/team-rooms/${roomId}/read`, { method: "POST" }).catch(() => {});
  }, [room?.messages.length, room?.unread, roomId]);

  const myBots = useMemo(() => state.bots.filter((bot) => !bot.personal && !bot.hidden && (room?.kind !== "channel" || isPrimaryBot(bot))), [state.bots, room?.kind]);
  const botsById = useMemo(() => new Map((room?.bots ?? []).map((bot) => [bot.id, bot])), [room?.bots]);
  const mentionsOwnBot = Boolean(room?.crossCompany && room.bots.some((bot) => bot.isMine && draft.toLowerCase().includes(`@${bot.displayName.toLowerCase()}`)));

  const act = async (work: () => Promise<unknown>, done?: string) => {
    setError(null);
    try {
      await work();
      if (done) setNotice(done);
      await load();
    } catch (cause) {
      setError(teamRoomError(cause));
    }
  };
  const send = () => {
    const body = draft.trim();
    if (!body) return;
    setDraft("");
    void act(() => api(`/api/team-rooms/${roomId}/messages`, { method: "POST", body: JSON.stringify({ body, clientMsgId: crypto.randomUUID() }) }));
  };

  if (!room) {
    return <div className="flex flex-1 items-center justify-center text-[13px] text-ink-secondary">{error ?? t("teamRooms.loading")}</div>;
  }
  const iAmOwner = room.isOwner;
  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-hairline/40 px-5 py-3">
        <div className="min-w-0">
          <h1 className="truncate text-[16px] font-semibold">{room.title}</h1>
          <p className="text-[12px] text-ink-secondary">{t("teamRooms.room.people", { count: room.members.length })} · {room.companies.join(", ")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={button} onClick={() => setDialog("members")}><Users size={14} />{t("teamRooms.room.members")}</button>
          {iAmOwner && !room.archived && <button className={button} onClick={() => setDialog("invite")}><Link2 size={14} />{t("teamRooms.room.invite")}</button>}
          <div className="relative">
            <button className={button} aria-expanded={addOpen} onClick={() => setAddOpen((open) => !open)} disabled={room.archived}><BotIcon size={14} />{t("teamRooms.room.addMyBot")}</button>
            {addOpen && (
              <div className="absolute right-0 top-full z-40 mt-2 w-60 rounded-xl border border-hairline/60 bg-panel p-1.5 shadow-xl">
                {myBots.filter((bot) => !room.bots.some((roomBot) => roomBot.localBotId === bot.id)).map((bot) => (
                  <button key={bot.id} className="block w-full truncate rounded-lg px-3 py-2 text-left text-[12px] hover:bg-control"
                    onClick={() => { setAddOpen(false); void act(() => api(`/api/team-rooms/${roomId}/bots`, { method: "POST", body: JSON.stringify({ botId: bot.id }) })); }}>
                    {bot.name}
                  </button>
                ))}
                <p className="px-3 py-2 text-[11px] text-ink-secondary">{t("teamRooms.room.privateBotNote")}</p>
              </div>
            )}
          </div>
          {iAmOwner
            ? !room.archived && <button className={button} onClick={() => void act(() => api(`/api/team-rooms/${roomId}/archive`, { method: "POST" }))}><LogOut size={14} />{t("teamRooms.room.close")}</button>
            : <button className={button} onClick={() => void act(async () => { await api(`/api/team-rooms/${roomId}/leave`, { method: "POST" }); onLeft(); })}><LogOut size={14} />{t("teamRooms.room.leave")}</button>}
        </div>
      </header>
      {room.crossCompany && <CrossCompanyBanner companies={room.companies} />}
      {(error || notice) && (
        <div role={error ? "alert" : "status"} className={cn("flex items-center justify-between gap-3 border-b px-5 py-2 text-[12px]", error ? "border-danger/20 bg-danger/10 text-danger" : "border-hairline/40 bg-raised text-ink")}>
          {error ?? notice}
          <button aria-label={t("common.close")} onClick={() => { setError(null); setNotice(null); }}><X size={13} /></button>
        </div>
      )}
      <div className="flex shrink-0 flex-wrap gap-2 border-b border-hairline/40 px-5 py-2">
        {room.bots.length === 0 && <span className="text-[12px] text-ink-secondary">{t("teamRooms.room.noBots")}</span>}
        {room.bots.map((bot) => (
          <span key={bot.id} className="inline-flex items-center gap-1.5 rounded-full border border-hairline/60 px-2.5 py-1 text-[12px]">
            <span className={cn("size-2 rounded-full", bot.available ? "bg-success" : "bg-ink-secondary/40")} aria-hidden />
            <button className="hover:underline" onClick={() => setDraft((text) => `${text}${text && !text.endsWith(" ") ? " " : ""}@${bot.displayName} `)}>{bot.displayName}</button>
            {!bot.available && <span className="text-ink-secondary">{t("teamRooms.bot.away")}</span>}
            {bot.isMine && room.kind !== "channel" && <button aria-label={t("teamRooms.bot.share")} title={t("teamRooms.bot.share")} onClick={() => setShareBot(bot)} className="text-ink-secondary hover:text-ink"><Settings2 size={13} /></button>}
            {(bot.isMine || iAmOwner) && <button aria-label={t("teamRooms.bot.remove")} title={t("teamRooms.bot.remove")} onClick={() => void act(() => api(`/api/team-rooms/bots/${bot.id}`, { method: "DELETE" }))} className="text-ink-secondary hover:text-danger"><X size={12} /></button>}
          </span>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <ul className="space-y-3">
          {room.messages.map((message) => {
            const status = message.turnStatus ? turnLabel(message.turnStatus, message.mentions.map((id) => botsById.get(id)?.displayName ?? "").filter(Boolean).join(", ")) : null;
            if (message.kind === "system") return <li key={message.id} className="text-center text-[12px] italic text-ink-secondary">{message.body}</li>;
            return (
              <li key={message.id} className="group">
                <div className="flex items-baseline gap-2 text-[12px]">
                  <span className={cn("font-semibold", message.kind === "bot" && "text-accent")}>{message.author}</span>
                  <span className="text-ink-secondary">{new Date(message.at).toLocaleString()}</span>
                  {message.imported && <span className="text-ink-secondary">· {t("teamRooms.message.fromThread")}</span>}
                  <button className="ml-auto hidden items-center gap-1 text-[11px] text-ink-secondary hover:text-ink group-hover:inline-flex"
                    onClick={() => void act(() => api(`/api/team-rooms/${roomId}/save-to-nexus`, { method: "POST", body: JSON.stringify({ messageId: message.id }) }), t("teamRooms.nexus.saved"))}>
                    <Save size={11} />{t("teamRooms.nexus.save")}
                  </button>
                </div>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px]">{message.body}</p>
                {status && <p className="mt-0.5 text-[11px] text-ink-secondary">{status}</p>}
              </li>
            );
          })}
          {room.approvals.map((approval) => (
            <li key={approval.id} className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[12px]">
              {approval.isMine ? t("teamRooms.approval.mine", { summary: approval.summary }) : t("teamRooms.approval.waiting", { name: approval.approverName, summary: approval.summary })}
            </li>
          ))}
        </ul>
        <div ref={endRef} />
      </div>
      {!room.archived ? (
        <div className="shrink-0 border-t border-hairline/40 px-5 py-3">
          {mentionsOwnBot && <p className="mb-2 text-[12px] text-warning">{t("teamRooms.composer.ownBotVisible")}</p>}
          <div className="flex items-end gap-2">
            <textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} aria-label={t("teamRooms.composer.label")}
              placeholder={t("teamRooms.composer.placeholder")}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); } }}
              className="min-h-[44px] flex-1 resize-none rounded-xl border border-hairline/60 bg-app px-3 py-2 text-[13px]" />
            <button className={primary} disabled={!draft.trim()} onClick={send} aria-label={t("teamRooms.composer.send")}><Send size={14} /></button>
          </div>
          <div className="mt-1 flex justify-end">
            <button className="text-[11px] text-ink-secondary hover:text-ink" onClick={() => void act(() => api(`/api/team-rooms/${roomId}/save-to-nexus`, { method: "POST", body: JSON.stringify({}) }), t("teamRooms.nexus.saved"))}>{t("teamRooms.nexus.saveRoom")}</button>
          </div>
        </div>
      ) : <p className="shrink-0 border-t border-hairline/40 px-5 py-3 text-[12px] text-ink-secondary">{t("teamRooms.room.closed")}</p>}
      {dialog === "invite" && <InviteDialog room={room} onClose={() => setDialog(null)} />}
      {dialog === "members" && (
        <Modal title={t("teamRooms.room.members")} onClose={() => setDialog(null)}>
          <ul className="space-y-2">
            {room.members.map((member) => (
              <li key={member.userId} className="flex items-center justify-between gap-3 text-[13px]">
                <span>{member.name} · <span className="text-ink-secondary">{member.company}</span>{member.role === "owner" && <span className="ml-1 text-ink-secondary">({t("teamRooms.room.owner")})</span>}</span>
                {iAmOwner && !member.isMe && <button className={button} onClick={() => void act(() => api(`/api/team-rooms/${roomId}/members/${member.userId}`, { method: "DELETE" }))}>{t("teamRooms.room.remove")}</button>}
              </li>
            ))}
          </ul>
        </Modal>
      )}
      {shareBot && <ShareSettingsDialog bot={shareBot} onClose={() => setShareBot(null)} onSaved={() => { setShareBot(null); void load(); }} />}
    </section>
  );
}

// ── The page ────────────────────────────────────────────────────────────

/** Notification targets carry an ID; the stored room decides which list opens. */
export function teamRoomViewKind(rooms: TeamRoomSummary[], roomId: string | null, fallback: "room" | "channel"): "room" | "channel" {
  const target = rooms.find(room => room.id === roomId);
  return target ? target.kind ?? "room" : fallback;
}

export function TeamRoomsPage() {
  const { state, dispatch } = useStore();
  const { enabled, status, rooms: allRooms, refresh } = useTeamRoomsStatus();
  const kind = teamRoomViewKind(allRooms, state.teamRooms.roomId, state.teamRooms.kind ?? "room");
  const rooms = allRooms.filter(room => (room.kind ?? "room") === kind);
  const [dialog, setDialog] = useState<"new" | "join" | null>(state.teamRooms.joinLink ? "join" : null);
  const [reconnecting, setReconnecting] = useState(false);
  const selected = state.teamRooms.roomId && rooms.some((room) => room.id === state.teamRooms.roomId) ? state.teamRooms.roomId : rooms[0]?.id ?? null;
  useEffect(() => { if (state.teamRooms.joinLink) setDialog("join"); }, [state.teamRooms.joinLink, state.teamRooms.nonce]);
  const open = (roomId: string | null) => dispatch({ type: "showTeamRooms", kind, roomId });

  const reconnect = async () => {
    setReconnecting(true);
    try { await api("/api/team-rooms/reconnect", { method: "POST" }); } catch { /* the status says why */ }
    await refresh();
    setReconnecting(false);
  };

  let body: ReactNode;
  if (!enabled) {
    body = <p className="m-auto max-w-md text-center text-[13px] text-ink-secondary">{t("teamRooms.off")}</p>;
  } else if (!status || status.state !== "ready") {
    body = (
      <div className="m-auto max-w-md text-center">
        <h2 className="text-[15px] font-semibold">{t("teamRooms.signIn.title")}</h2>
        <p className="mt-2 text-[13px] text-ink-secondary">{status?.state === "error" ? teamRoomError(new ApiError(status.message, 503, { code: status.code })) : t("teamRooms.signIn.body")}</p>
        <button className={cn(primary, "mt-4")} disabled={reconnecting} onClick={() => void reconnect()}>{t("teamRooms.signIn.retry")}</button>
      </div>
    );
  } else {
    body = (
      <div className="flex min-h-0 flex-1">
        <nav aria-label={t(kind === "channel" ? "sidebar.view.channels" : "teamRooms.title")} className="flex w-64 shrink-0 flex-col border-r border-hairline/40 max-md:hidden">
          <div className="flex gap-2 p-3">
            <button className={cn(primary, "flex-1 justify-center")} onClick={() => setDialog("new")}><MessageSquarePlus size={14} />{t(kind === "channel" ? "channels.new" : "teamRooms.new.button")}</button>
            <button className={button} onClick={() => setDialog("join")} title={t("teamRooms.join.title")} aria-label={t("teamRooms.join.title")}><Link2 size={14} /></button>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {rooms.length === 0 && <li className="px-2 py-3 text-[12px] text-ink-secondary">{t("teamRooms.empty")}</li>}
            {rooms.map((room) => (
              <li key={room.id}>
                <button onClick={() => open(room.id)} className={cn("flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px]", room.id === selected ? "bg-raised" : "hover:bg-raised/50")}>
                  <span className="min-w-0 flex-1 truncate">{room.title}</span>
                  {room.crossCompany && <span title={t("teamRooms.list.crossCompany")} className="size-2 rounded-full bg-warning" />}
                  {room.unread > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] text-white">{badgeText(room.unread)}</span>}
                </button>
              </li>
            ))}
          </ul>
          <p className="border-t border-hairline/40 px-3 py-2 text-[11px] text-ink-secondary">{t("teamRooms.signedInAs", { name: status.name, company: status.company ?? t("teamRooms.noCompany") })}</p>
        </nav>
        {selected ? <RoomView key={selected} roomId={selected} onLeft={() => { open(null); void refresh(); }} /> : (
          <div className="m-auto max-w-md text-center text-[13px] text-ink-secondary">
            <p>{t(kind === "channel" ? "channels.intro" : "teamRooms.intro")}</p>
            <div className="mt-4 flex justify-center gap-2">
              <button className={primary} onClick={() => setDialog("new")}>{t(kind === "channel" ? "channels.new" : "teamRooms.new.button")}</button>
              <button className={button} onClick={() => setDialog("join")}>{t("teamRooms.join.title")}</button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-app text-ink">
      <header className="flex shrink-0 items-center gap-2.5 border-b border-hairline/40 px-6 py-4 max-md:pl-12">
        <Users size={18} className="text-ink-secondary" />
        <h1 className="text-[17px] font-semibold">{t(kind === "channel" ? "sidebar.view.channels" : "teamRooms.title")}</h1>
      </header>
      {body}
      {dialog === "new" && <NewRoomDialog kind={kind} onClose={() => setDialog(null)} onCreated={(roomId) => { setDialog(null); open(roomId); void refresh(); }} />}
      {dialog === "join" && <JoinDialog initialLink={state.teamRooms.joinLink ?? ""} onClose={() => setDialog(null)} onJoined={(roomId, joinedKind) => { setDialog(null); dispatch({ type: "showTeamRooms", kind: joinedKind, roomId }); void refresh(); }} />}
    </main>
  );
}

/** "Share to a Team Room" in a bot conversation's header. Hidden unless
 * Team Rooms are on, and never offered for the Private Bot. */
export function ShareToTeamRoomButton({ bot }: { bot: { id: string; name: string; threadId: string; personal?: true; tasks?: { threadId: string; title?: string }[] } }) {
  const { dispatch } = useStore();
  const { enabled } = useTeamRoomsStatus();
  const [open, setOpen] = useState(false);
  if (!enabled || bot.personal || window.ogb?.remoteClient?.active === true) return null;
  const title = bot.tasks?.find((task) => task.threadId === bot.threadId)?.title || bot.name;
  return (
    <>
      <button onClick={() => setOpen(true)} aria-label={t("teamRooms.share.button")} title={t("teamRooms.share.button")} className="rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink">
        <Users size={18} />
      </button>
      {open && <ShareThreadDialog botId={bot.id} threadId={bot.threadId} defaultTitle={title} onClose={() => setOpen(false)}
        onShared={(roomId) => { setOpen(false); dispatch({ type: "showTeamRooms", roomId }); }} />}
    </>
  );
}
