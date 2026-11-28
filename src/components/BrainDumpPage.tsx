// Brain dump: paste everything on your mind, get one task per line with a
// proposed bot (shared/brain-dump.ts, keywords read from each bot's own name,
// title and description). Nothing is sent until the person presses Send on a
// row; each Send opens a new task on that bot with the line as its first
// message, through the same task and message routes the chat uses. The mic
// is the Composer's on-device dictation: it only fills the box.
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ListChecks, Loader2, Mic, X } from "lucide-react";

import { cn } from "@/lib/cn";
import { finishComposerDictation, formatShortcut, registerDictationTarget, useDictationShortcut } from "@/lib/dictation-shortcut";
import { dictationEndNotice } from "@/lib/composer-speech";
import { t } from "@/lib/i18n";
import { api, useStore } from "@/state/store";
import { useDesktopCapabilities } from "./DesktopCapabilities";
import { botKeywords, brainDumpToTasks } from "../../shared/brain-dump";

interface Row {
  key: string;
  text: string;
  botId: string;
  state: "open" | "sending" | "sent" | "skipped";
  error?: string;
}

export function BrainDumpPage() {
  const { state } = useStore();
  const bots = useMemo(() => state.bots.filter((bot) => !bot.hidden), [state.bots]);
  const [dump, setDump] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const { capabilities } = useDesktopCapabilities();
  const dictationKeys = formatShortcut(useDictationShortcut());
  const [recording, setRecording] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const baseText = useRef("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Same flow as Composer: partials stream into the box while the native
  // helper runs, the final transcript stays there. Nothing is sent.
  useEffect(() => {
    if (!recording) return;
    const bridge = window.ogb;
    if (!bridge) { setRecording(false); return; }
    setSpeechError(null);
    const offTranscript = bridge.onSpeechTranscript((line) => {
      if (typeof line.text === "string") setDump(baseText.current ? `${baseText.current} ${line.text}` : line.text);
    });
    const offEnd = bridge.onSpeechEnd(({ code, reason }) => {
      setRecording(false);
      const notice = dictationEndNotice(code, reason);
      if (notice) setSpeechError(t(notice.key));
    });
    void bridge.speechStart();
    return () => { offTranscript(); offEnd(); void bridge.speechStop(); };
  }, [recording]);

  const toggleMic = () => {
    if (!capabilities.dictation.available || !window.ogb) {
      setSpeechError(t(capabilities.dictation.reasonCode === "unsupported-platform" ? "composer.dictation.macOnly" : "composer.dictation.unavailable"));
      return;
    }
    if (recording) { void finishComposerDictation(window.ogb, () => setRecording(false)); return; }
    baseText.current = dump.trim();
    setRecording(true);
  };
  const toggleMicRef = useRef(toggleMic);
  toggleMicRef.current = toggleMic;
  useEffect(() => registerDictationTarget({
    input: () => inputRef.current,
    toggle: () => {
      const input = inputRef.current;
      if (input && document.activeElement !== input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      toggleMicRef.current();
    },
  }), []);

  const sort = () => {
    const targets = bots.map((bot) => ({ id: bot.id, name: bot.name, keywords: botKeywords(bot) }));
    setRows(brainDumpToTasks(dump, targets).map((task, i) => ({ key: `${i}-${task.text}`, text: task.text, botId: task.botId ?? "", state: "open" })));
  };
  const patch = (key: string, change: Partial<Row>) => setRows((all) => all.map((row) => (row.key === key ? { ...row, ...change } : row)));

  const send = async (row: Row) => {
    patch(row.key, { state: "sending", error: undefined });
    try {
      const { task } = await api<{ task: { threadId: string } }>(`/api/bots/${row.botId}/tasks`, {
        method: "POST",
        body: JSON.stringify({ title: row.text.slice(0, 80) }),
      });
      await api(`/api/bots/${row.botId}/messages`, {
        method: "POST",
        body: JSON.stringify({ text: row.text, threadId: task.threadId, sendId: crypto.randomUUID() }),
      });
      patch(row.key, { state: "sent" });
    } catch (e) {
      patch(row.key, { state: "open", error: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-app px-7 py-5 text-[13px] text-ink">
      <div className="flex items-center gap-3">
        <ListChecks size={20} className="text-accent" />
        <h1 className="text-[20px] font-semibold">Brain dump</h1>
      </div>
      <p className="mt-1 text-ink-secondary">Paste everything on your mind. Each line becomes a task with a suggested bot. Nothing is sent until you press Send.</p>
      <textarea
        ref={inputRef}
        value={dump}
        onChange={(e) => setDump(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && recording) setRecording(false); }}
        rows={8}
        aria-label="Brain dump"
        placeholder={"- book the flight for next week\n- review the open PR\n- draft a LinkedIn post"}
        className="mt-4 w-full rounded-xl border border-hairline bg-card p-3 text-[13px] text-ink outline-none focus:border-accent"
      />
      {speechError && <p className="mt-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] text-warning">{speechError}</p>}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={sort}
          disabled={!dump.trim() || recording}
          className="rounded-lg bg-accent px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-60"
        >
          Sort into tasks
        </button>
        {capabilities.dictation.available && (
          <>
            <button
              type="button"
              onClick={toggleMic}
              aria-label={recording ? t("composer.dictation.stop") : t("composer.dictation.start")}
              title={recording ? t("composer.dictation.stopHint", { shortcut: dictationKeys }) : t("composer.dictation.hint", { shortcut: dictationKeys })}
              className={cn("flex size-8 items-center justify-center rounded-full", recording ? "animate-pulse bg-danger/20 text-danger" : "text-ink-secondary hover:bg-raised hover:text-ink")}
            >
              <Mic size={18} />
            </button>
            <span className="text-[12px] text-ink-secondary">{recording ? "Listening. Only fills the box." : "Dictate: fills the box, nothing sends until you press Sort or Send."}</span>
          </>
        )}
      </div>

      {rows.length > 0 && (
        <ul className="mt-5 space-y-2">
          {rows.map((row) => (
            <li key={row.key} className="rounded-xl border border-hairline/40 bg-card p-3" data-state={row.state}>
              <div className="flex flex-wrap items-center gap-2">
                <span className={row.state === "skipped" ? "min-w-0 flex-1 text-ink-secondary line-through" : "min-w-0 flex-1"}>{row.text}</span>
                {row.state === "sent" ? (
                  <span className="flex items-center gap-1 text-[12px] text-success"><Check size={13} /> Sent to {bots.find((bot) => bot.id === row.botId)?.name}</span>
                ) : row.state === "skipped" ? (
                  <button type="button" onClick={() => patch(row.key, { state: "open" })} className="text-[12px] text-accent hover:underline">Undo</button>
                ) : (
                  <>
                    <select
                      value={row.botId}
                      onChange={(e) => patch(row.key, { botId: e.target.value })}
                      disabled={row.state === "sending"}
                      aria-label="Send to"
                      className="rounded-lg border border-hairline bg-inset px-2 py-1 text-[12px] text-ink"
                    >
                      <option value="">Choose a bot</option>
                      {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
                    </select>
                    <button
                      type="button"
                      onClick={() => void send(row)}
                      disabled={!row.botId || row.state === "sending"}
                      className="flex items-center gap-1 rounded-lg bg-accent px-3 py-1 text-[12px] font-medium text-white disabled:opacity-60"
                    >
                      {row.state === "sending" && <Loader2 size={12} className="animate-spin" />} Send
                    </button>
                    <button type="button" onClick={() => patch(row.key, { state: "skipped" })} disabled={row.state === "sending"} aria-label="Skip" className="rounded-lg p-1 text-ink-secondary hover:bg-raised">
                      <X size={14} />
                    </button>
                  </>
                )}
              </div>
              {row.error && <p className="mt-1.5 text-[12px] text-danger">{row.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
