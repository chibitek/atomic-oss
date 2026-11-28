// Board of Advisors: the seven-seat board read from the Nexus folder
// "Board of Advisors" (GET /api/board). Read-only. Advice only; Erick decides.
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { ChevronLeft, FileText, Landmark, Loader2, RefreshCw } from "lucide-react";

import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { seatInitials, seatMatches, type BoardDecision, type BoardSeat, type BoardSnapshot } from "../../shared/board";

/** Per-seat accent from the approved mock. Presentation only; unknown seats get the app accent. */
const SEAT_ACCENT: Record<string, string> = {
  "steve-jobs": "#f5f5f7",
  "paul-graham": "#ff8a3d",
  "alex-hormozi": "#ffcc33",
  "gary-vaynerchuk": "#ff5ab4",
  "dan-martell": "#38d591",
  "gino-wickman": "#7fc0ff",
  "warren-buffett": "#c9a46a",
};
const accentOf = (slug: string) => SEAT_ACCENT[slug] ?? "#459ffe";
const accentStyle = (slug: string) => ({ "--seat": accentOf(slug) }) as CSSProperties;

function Pill({ children, tone }: { children: React.ReactNode; tone?: "ok" | "accent" | "warn" }) {
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-[11px]",
        tone === "ok" ? "border-success/40 text-success"
          : tone === "accent" ? "border-accent/40 text-accent"
            : tone === "warn" ? "border-warning/40 text-warning"
              : "border-hairline bg-inset text-ink-secondary",
      )}
    >
      {children}
    </span>
  );
}

function SeatBadge({ seat, size = 44 }: { seat: BoardSeat; size?: number }) {
  return (
    <div
      style={{ ...accentStyle(seat.slug), width: size, height: size }}
      className="grid shrink-0 place-items-center rounded-xl border border-[color-mix(in_srgb,var(--seat)_45%,transparent)] bg-[color-mix(in_srgb,var(--seat)_22%,#191919)] text-[15px] font-bold text-[var(--seat)]"
    >
      {seatInitials(seat.name)}
    </div>
  );
}

function lastScore(seat: BoardSeat, decisions: BoardDecision[]): number | null {
  for (const d of decisions) {
    const vote = d.votes.find((v) => seatMatches(seat.name, v.seat));
    if (vote?.score != null) return vote.score;
  }
  return null;
}

function SeatCard({ seat, decisions, onOpen }: { seat: BoardSeat; decisions: BoardDecision[]; onOpen: () => void }) {
  const last = lastScore(seat, decisions);
  return (
    <button
      onClick={onOpen}
      style={accentStyle(seat.slug)}
      className="relative overflow-hidden rounded-2xl border border-hairline bg-card p-3.5 text-left transition hover:bg-raised/60"
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] bg-[var(--seat)]" />
      <SeatBadge seat={seat} />
      <h3 className="mb-0.5 mt-2.5 text-[14px] font-semibold text-ink">{seat.name}</h3>
      <div className="text-[11px] font-semibold text-[var(--seat)]">{seat.pillar}</div>
      <p className="my-2 text-[12px] text-ink-secondary">{seat.question}</p>
      <div className="flex flex-wrap gap-1.5">
        <Pill>{seat.sourceCount} sources</Pill>
        <Pill>{seat.rules.length} rules</Pill>
        {last !== null && <Pill>last: {last}/10</Pill>}
      </div>
    </button>
  );
}

function Box({ title, extra, children, className }: { title: string; extra?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-hairline bg-panel p-3.5", className)}>
      <h4 className="mb-2.5 flex items-center gap-2 text-[13px] font-semibold text-ink">{title}{extra}</h4>
      {children}
    </section>
  );
}

function LatestSession({ decision, seats }: { decision: BoardDecision | undefined; seats: BoardSeat[] }) {
  if (!decision) {
    return <Box title="Roast Room · latest session"><p className="text-[12px] text-ink-secondary">No sessions in the Nexus folder yet.</p></Box>;
  }
  return (
    <Box title="Roast Room · latest session" extra={<Pill>{decision.date}</Pill>}>
      <p className="mb-2 text-[12px] text-ink">{decision.question}</p>
      {decision.votes.map((vote) => {
        const seat = seats.find((s) => seatMatches(s.name, vote.seat));
        const weight = decision.weights.find((w) => seat && seatMatches(seat.name, w.seat))?.weight;
        return (
          <div key={vote.seat} style={accentStyle(seat?.slug ?? "")} className="grid grid-cols-[92px_1fr_20px] items-center gap-2 py-0.5 text-[12px]">
            <span className="truncate text-ink">{vote.seat}{weight ? ` ×${weight}` : ""}</span>
            <div className="h-1.5 overflow-hidden rounded-full bg-inset">
              <i className="block h-full bg-[var(--seat)]" style={{ width: `${(vote.score ?? 0) * 10}%` }} />
            </div>
            <b className="text-right text-ink">{vote.score ?? "-"}</b>
          </div>
        );
      })}
      {decision.tally && <p className="mt-1.5 text-[11px] text-ink-secondary">Round 3: {decision.tally}</p>}
    </Box>
  );
}

function LatestVerdict({ decision }: { decision: BoardDecision | undefined }) {
  if (!decision) return <Box title="Latest verdict"><p className="text-[12px] text-ink-secondary">No verdicts yet.</p></Box>;
  return (
    <Box title="Latest verdict">
      <div className="text-[28px] font-bold text-ink">{decision.score?.toFixed(2) ?? "-"}</div>
      <Pill tone="accent">{decision.verdict}</Pill>
      <Row label={`${decision.conditions} conditions`} value="open loops in Nexus" />
      <Row label="Kill criteria" value={String(decision.killCriteria)} />
      <Row label="Erick decision" value={<Pill tone="warn">{decision.erickDecision}</Pill>} />
    </Box>
  );
}

function Row({ label, value }: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-hairline py-1.5 text-[12px] first:border-t-0">
      <span className="text-ink">{label}</span>
      <span className="text-ink-secondary">{value}</span>
    </div>
  );
}

function DecisionLog({ decisions }: { decisions: BoardDecision[] }) {
  return (
    <Box title="Decision log">
      {decisions.length === 0 && <p className="text-[12px] text-ink-secondary">No decisions in the Nexus folder yet.</p>}
      {decisions.map((d) => <Row key={d.path} label={`${d.date} ${d.slug}`} value={<span className="font-mono">{d.score?.toFixed(2) ?? "-"}</span>} />)}
      <p className="mt-1.5 text-[11px] text-ink-secondary">Bands: GO ≥7.5 · CONDITIONS 6.0 to 7.4 · RESHAPE 4.5 to 5.9 · DON'T &lt;4.5</p>
    </Box>
  );
}

type SeatTab = "persona" | "corpus" | "skills" | "history";

function SeatDetail({ seat, decisions, onBack }: { seat: BoardSeat; decisions: BoardDecision[]; onBack: () => void }) {
  const [tab, setTab] = useState<SeatTab>("persona");
  const history = decisions
    .map((d) => ({ d, vote: d.votes.find((v) => seatMatches(seat.name, v.seat)) }))
    .filter((x) => x.vote);
  const tabs: Array<[SeatTab, string]> = [
    ["persona", "Persona"],
    ["corpus", `Corpus (${seat.sourceCount} sources)`],
    ["skills", "Skills"],
    ["history", "History"],
  ];
  return (
    <div style={accentStyle(seat.slug)}>
      <button onClick={onBack} className="flex items-center gap-1 text-[12px] text-ink-secondary hover:text-ink">
        <ChevronLeft size={14} /> Board of Advisors › Seats
      </button>
      <div className="mt-2.5 flex items-center gap-3">
        <SeatBadge seat={seat} size={64} />
        <div className="min-w-0">
          <h1 className="text-[20px] font-semibold text-ink">{seat.name}</h1>
          <div className="font-semibold text-[var(--seat)]">{seat.pillar}</div>
          <div className="text-[12px] text-ink-secondary">Advisor persona modeled on public work. Not {seat.name}.</div>
        </div>
      </div>
      <div role="tablist" className="mt-4 flex gap-1 border-b border-hairline">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={cn("-mb-px border-b-2 px-3 py-2 text-[13px]", tab === key ? "border-accent text-ink" : "border-transparent text-ink-secondary hover:text-ink")}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mt-3.5 grid gap-3 lg:grid-cols-[1.4fr_1fr]">
        {tab === "persona" && (
          <Box title="Owns the question" className="lg:col-span-2">
            <p className="mb-3 text-[16px] font-semibold text-ink">“{seat.question}”</p>
            <h4 className="mb-2 text-[13px] font-semibold text-ink">The rules {seat.name.split(" ")[0]} decides by</h4>
            {seat.rules.length === 0 && <p className="text-[12px] text-ink-secondary">No rules found in _hot.md.</p>}
            {seat.rules.map((rule) => (
              <div key={rule.n} className="border-t border-hairline py-2 text-[12px] first:border-t-0">
                <b className="block text-ink">{rule.n}. {rule.title}</b>
                <span className="text-ink-secondary">{rule.detail}</span>
              </div>
            ))}
          </Box>
        )}
        {tab === "corpus" && (
          <Box title="Corpus files" className="lg:col-span-2">
            {seat.files.map((path) => (
              <div key={path} className="flex items-center gap-2 border-t border-hairline py-1.5 text-[12px] first:border-t-0">
                <FileText size={13} className="text-ink-secondary" />
                <span className="flex-1 font-mono text-ink">{path}</span>
                {path.endsWith("/_hot.md") && <span className="text-ink-secondary">pinned</span>}
              </div>
            ))}
            {seat.corpus && <p className="mt-1.5 text-[11px] text-ink-secondary">{seat.corpus}</p>}
          </Box>
        )}
        {tab === "skills" && (
          <Box title="Skills & feeds" className="lg:col-span-2">
            <div className="flex flex-wrap gap-1.5">
              {seat.skills.map((skill) => <Pill key={skill} tone="accent">{skill}</Pill>)}
              {seat.feeds.map((feed) => <Pill key={feed}>feed: {feed}</Pill>)}
            </div>
            {seat.skills.length === 0 && <p className="mt-2 text-[12px] text-ink-secondary">No skills listed for this seat yet. Add a "Skills:" line to persona.md.</p>}
          </Box>
        )}
        {tab === "history" && (
          <Box title="Track record" className="lg:col-span-2">
            {history.length === 0 && <p className="text-[12px] text-ink-secondary">No sessions yet.</p>}
            {history.map(({ d, vote }) => (
              <Row key={d.path} label={`${d.date} ${d.slug}`} value={<><b className="text-ink">{vote!.score ?? "-"}</b> · <Pill tone={vote!.vote === "DISSENT" ? "warn" : undefined}>{vote!.vote}</Pill></>} />
            ))}
          </Box>
        )}
      </div>
    </div>
  );
}

export function BoardPage() {
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openSlug, setOpenSlug] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await api<BoardSnapshot>("/api/board", { timeoutMs: 60_000 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const seats = snapshot?.seats ?? [];
  const decisions = snapshot?.decisions ?? [];
  const open = useMemo(() => seats.find((s) => s.slug === openSlug) ?? null, [seats, openSlug]);

  return (
    <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-app px-7 py-5 text-[13px] text-ink">
      {open ? (
        <SeatDetail seat={open} decisions={decisions} onBack={() => setOpenSlug(null)} />
      ) : (
        <>
          <div className="flex items-center gap-3">
            <Landmark size={20} className="text-accent" />
            <h1 className="text-[20px] font-semibold">Board of Advisors</h1>
            {snapshot && <Pill tone="ok">{seats.length} seats</Pill>}
            <button
              onClick={() => void load()}
              disabled={loading}
              className="ml-auto flex items-center gap-1.5 rounded-lg bg-raised px-3 py-1.5 text-[12px] text-ink hover:bg-raised/70 disabled:opacity-60"
            >
              {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Refresh
            </button>
          </div>
          <p className="mt-1 text-ink-secondary">Advice only. Erick decides. Advisors never message, buy, publish or edit.</p>

          <div className="my-4 flex items-center gap-3.5 rounded-2xl border border-accent/30 bg-gradient-to-r from-accent/15 to-panel px-4 py-3">
            <div style={{ "--seat": "#459ffe" } as CSSProperties} className="grid h-11 w-11 place-items-center rounded-xl border border-accent/40 bg-accent/15 font-bold text-accent">CoS</div>
            <div>
              <b>Chief of Staff · Chair</b>
              <div className="text-ink-secondary">Sets weights before round 1, runs 3 rounds, scores, writes the verdict. Never argues a side.</div>
            </div>
          </div>

          {error && (
            <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-[12px] text-danger">
              Could not read the Board from Nexus: {error}
            </div>
          )}
          {snapshot && snapshot.missing.length > 0 && (
            <div className="mb-4 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] text-warning">
              Missing from the Nexus folder: {snapshot.missing.join(", ")}
            </div>
          )}
          {loading && !snapshot && <div className="flex items-center gap-2 text-ink-secondary"><Loader2 size={14} className="animate-spin" /> Reading the Board of Advisors folder…</div>}

          {seats.length > 0 && (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">
              {seats.map((seat) => <SeatCard key={seat.slug} seat={seat} decisions={decisions} onOpen={() => setOpenSlug(seat.slug)} />)}
            </div>
          )}

          {snapshot && (
            <div className="mt-3.5 grid gap-3 lg:grid-cols-[1.25fr_1fr_1fr]">
              <LatestSession decision={decisions[0]} seats={seats} />
              <LatestVerdict decision={decisions[0]} />
              <DecisionLog decisions={decisions} />
            </div>
          )}
        </>
      )}
    </main>
  );
}
