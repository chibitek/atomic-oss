import { useEffect, useState } from "react";
import { api } from "@/state/store";
import { modelEvidenceMetrics, servedBy, type ModelEvidenceRow } from "../../shared/model-evidence";
interface EvidenceReply {
  rows: ModelEvidenceRow[]; metrics: ReturnType<typeof modelEvidenceMetrics>;
  incomplete: boolean; writeFailures: number; current: string | null; last: string | null; interrupted: boolean;
}
const today = () => new Date().toISOString().slice(0, 10);
const percent = (value: number | null) => value === null ? "Not confirmed" : `${(value * 100).toFixed(1)}%`;
export function ModelDetails({ botId, threadId }: { botId: string; threadId: string }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(() => new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const [data, setData] = useState<EvidenceReply | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = async () => {
      try {
        const reply = await api<EvidenceReply>(`/api/bots/${encodeURIComponent(botId)}/model-evidence?threadId=${encodeURIComponent(threadId)}&from=${from}&to=${to}`);
        if (!cancelled) { setData(reply); setError(""); }
      } catch { if (!cancelled) { setData(null); setError("Model evidence could not be loaded. Try refreshing."); } }
    };
    setData(null); void load();
    const timer = setInterval(() => void load(), 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [open, botId, threadId, from, to, refresh]);
  return <details className="relative text-sm" onKeyDown={event => { if (event.key === "Escape") { event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); } }} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer rounded-full border border-hairline/40 px-2.5 py-1 focus-visible:ring-2 focus-visible:ring-accent">Model details</summary>
    {open && <section aria-label="Model evidence" className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-[min(48rem,90vw)] overflow-auto rounded-xl border border-hairline bg-raised p-4 shadow-xl">
      <h2 className="font-semibold">Model evidence for this conversation</h2>
      <p className="my-2 text-ink-secondary">Provider-reported identity, not the bot's self-description. Session reports and requested names are not response confirmation.</p>
      <div className="flex flex-wrap gap-3">
        <label>From <input type="date" value={from} onChange={event => setFrom(event.target.value)} className="bg-inset" /></label>
        <label>To <input type="date" value={to} onChange={event => setTo(event.target.value)} className="bg-inset" /></label>
        <button type="button" onClick={() => setRefresh(value => value + 1)} className="underline">Refresh evidence</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Loading model evidence</p>}
      {data && <>
        {(data.incomplete || data.interrupted) && <p role="status">History may be incomplete. {data.interrupted ? "The previous process ended without a recorded completion." : "Some evidence could not be saved or read."}</p>}
        <p className="my-2">{data.current ? "A turn is in progress; confirmation can arrive during its responses." : "No running turn recorded in this range."}</p>
        <dl className="grid grid-cols-2 gap-2 my-3">
          <dt>Turns</dt><dd>{data.metrics.turns}</dd>
          <dt>Observed calls / confirmed calls</dt><dd>{data.metrics.observedCalls} / {data.metrics.confirmedCalls}</dd>
          <dt>Confirmation coverage</dt><dd>{percent(data.metrics.confirmationCoverage)}</dd>
          <dt>Exact model-name mismatch rate</dt><dd>{percent(data.metrics.mismatchRate)}</dd>
          <dt>Turns with fallback</dt><dd>{data.metrics.fallbackTurns} ({percent(data.metrics.fallbackFrequency)})</dd>
        </dl>
        <p className="text-ink-secondary">Mismatch compares the recorded expected ID with the response ID. Aliases and versioned names can differ without a routing fault. Calls hidden by an engine cannot be counted.</p>
        <h3 className="mt-3 font-semibold">Confirmed calls by model</h3>
        <ul>{Object.entries(data.metrics.counts).map(([model, count]) => <li key={model}>{model}: {count}</li>)}</ul>
        <h3 className="mt-3 font-semibold">Current and historical turns</h3>
        {!data.rows.length && <p>No model evidence recorded in this range.</p>}
        {[...new Set(data.rows.map(row => row.logicalTurnId))].reverse().map(id => {
          const rows = data.rows.filter(row => row.logicalTurnId === id);
          const served = servedBy(rows);
          return <details key={id} className="border-t border-hairline py-2" open={id === data.last}>
            <summary className="cursor-pointer">{new Date(rows[0]!.at).toLocaleString()} · {rows[0]!.label}{served && ` · served by ${served.provider} / ${served.model}`} · {id === data.current ? "Running" : rows.at(-1)?.kind}</summary>
            <p className="break-all text-xs">Turn {id}</p>
            <table className="w-full text-left text-xs"><thead><tr><th scope="col">Event</th><th scope="col">Expected</th><th scope="col">Reported</th><th scope="col">Evidence</th></tr></thead>
              <tbody>{rows.map(row => <tr key={row.id}><td>{row.kind}{row.reason ? `: ${row.reason}` : ""}</td><td className="break-all">{row.model ?? "Unknown"}</td><td className="break-all">{row.provider} / {row.reportedModel ?? "Not reported"}</td><td>{row.level}{row.responseId && <div className="break-all">Response: {row.responseId}</div>}</td></tr>)}</tbody>
            </table>
          </details>;
        })}
      </>}
    </section>}
  </details>;
}
