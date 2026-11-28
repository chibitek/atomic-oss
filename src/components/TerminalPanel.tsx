// The Computer panel's Terminal tab (docs/computer-terminal.md): an xterm
// view on a shell the server opens in the bot's Local VM or VPS container, or
// on this computer. Output arrives as newline-delimited JSON over one fetch;
// keystrokes go back as small POSTs in order.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type Bot } from "@/state/store";

export type TerminalPlace = "vm" | "cloud" | "local";

export function TerminalPanel({ bot, localEnabled }: { bot: Bot; localEnabled: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<TerminalPlace>(bot.computer === "cloud" ? "cloud" : "vm");
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<{ kind: "opening" | "open" | "closed" | "error"; text?: string }>({ kind: "opening" });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      theme: { background: "#0b0f14" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(el);
    const abort = new AbortController();
    let id: string | null = null;
    // ponytail: one in-flight POST at a time keeps keystrokes ordered; a
    // WebSocket if typing latency ever matters.
    let queue: Promise<unknown> = Promise.resolve();
    term.onData((data) => {
      if (!id) return;
      queue = queue.then(() => api(`/api/terminal/${id}/input`, { method: "POST", body: JSON.stringify({ data }) })).catch(() => {});
    });
    setStatus({ kind: "opening" });
    (async () => {
      try {
        const opened: { id: string; label: string } = await api(`/api/bots/${bot.id}/terminal`, {
          method: "POST",
          body: JSON.stringify({ place, threadId: bot.threadId, cols: term.cols, rows: term.rows }),
          signal: abort.signal,
        });
        id = opened.id;
        setStatus({ kind: "open", text: opened.label });
        term.focus();
        const res = await fetch(`/api/terminal/${opened.id}/stream`, { signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`${res.status} ${res.statusText}`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffered = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffered += decoder.decode(value, { stream: true });
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          for (const line of lines) {
            if (!line) continue;
            const event = JSON.parse(line) as { type: "output"; data: string } | { type: "exit"; code: number | null };
            if (event.type === "output") term.write(event.data);
            else setStatus({ kind: "closed", text: t("terminal.exited", { code: String(event.code ?? "?") }) });
          }
        }
        setStatus((current) => (current.kind === "open" ? { kind: "closed", text: t("terminal.disconnected") } : current));
      } catch (cause) {
        if (abort.signal.aborted) return;
        setStatus({ kind: "error", text: cause instanceof Error ? cause.message : String(cause) });
      }
    })();
    return () => {
      abort.abort();
      observer.disconnect();
      term.dispose();
      if (id) void fetch(`/api/terminal/${id}`, { method: "DELETE" }).catch(() => {});
    };
  }, [bot.id, bot.threadId, place, generation]);

  const places: Array<{ key: TerminalPlace; label: string }> = [
    { key: "vm", label: t("terminal.place.vm") },
    { key: "cloud", label: t("terminal.place.cloud") },
    ...(localEnabled ? [{ key: "local" as const, label: t("terminal.place.local") }] : []),
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-4" data-testid="terminal-panel">
      <div className="mb-2 mt-2 flex items-center gap-2 text-[12px] text-ink-secondary">
        <div className="flex overflow-hidden rounded-md border border-hairline/40" role="group" aria-label={t("terminal.placeAria")}>
          {places.map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={place === option.key}
              onClick={() => setPlace(option.key)}
              className={cn("px-2 py-0.5", place === option.key ? "bg-control text-ink" : "hover:text-ink")}
            >{option.label}</button>
          ))}
        </div>
        <span className={cn("min-w-0 truncate", status.kind === "error" && "text-danger")} role={status.kind === "error" ? "alert" : undefined}>
          {status.kind === "opening" ? t("terminal.opening") : status.text}
        </span>
        {(status.kind === "closed" || status.kind === "error") && (
          <button type="button" onClick={() => setGeneration((n) => n + 1)} className="ml-auto flex items-center gap-1 rounded-md px-2 py-0.5 hover:bg-control hover:text-ink">
            <RotateCw size={12} /> {t("terminal.reconnect")}
          </button>
        )}
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-hidden rounded-xl bg-[#0b0f14] p-1" />
    </div>
  );
}
