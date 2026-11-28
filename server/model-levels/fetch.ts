// The thin network part: read one source's `latest` split from the Hugging
// Face datasets server, 100 rows a page, without an account. Only the
// `overall` category is graded, and the dataset lists it first, so paging
// stops at the first page that also holds another category.
import { parseLeaderboardRows, rowsUrl, type SourceDef } from "./sources.ts";
import type { SourceSnapshot } from "./types.ts";

export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

export interface FetchOptions {
  fetch: FetchLike;
  now?: () => Date;
  /** Waits between pages and retries; injectable so tests do not sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Per request. */
  timeoutMs?: number;
}

const PAGE = 100;
const MAX_PAGES = 30;
const MAX_RETRIES = 4;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function fetchSource(source: SourceDef, options: FetchOptions): Promise<SourceSnapshot> {
  const sleep = options.sleep ?? defaultSleep;
  const raw: unknown[] = [];
  let offset = 0;
  let total = Infinity;
  let retries = 0;
  for (let page = 0; offset < total && page < MAX_PAGES; ) {
    const response = await options.fetch(rowsUrl(source, offset, PAGE), {
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      // The datasets server rate-limits bursts with 429; back off and retry.
      if ((response.status === 429 || response.status >= 500) && retries < MAX_RETRIES) {
        retries += 1;
        const after = Number(response.headers.get("retry-after"));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 120) * 1000 : 5_000 * retries);
        continue;
      }
      throw new Error(`${source.id}: HTTP ${response.status}`);
    }
    retries = 0;
    const body = await response.json() as { rows?: Array<{ row?: unknown }>; num_rows_total?: number };
    if (!Array.isArray(body.rows)) throw new Error(`${source.id}: unexpected response`);
    total = typeof body.num_rows_total === "number" ? body.num_rows_total : 0;
    const rows = body.rows.map((entry) => entry.row);
    raw.push(...rows);
    offset += PAGE;
    page += 1;
    if (rows.some((row) => (row as { category?: unknown } | null)?.category !== "overall")) break;
    if (offset < total) await sleep(1_000);
  }
  const { rows, publishDate } = parseLeaderboardRows(raw);
  if (rows.length === 0 || !publishDate) throw new Error(`${source.id}: no usable rows`);
  return { source: source.id, publishDate, fetchedAt: (options.now?.() ?? new Date()).toISOString(), rows };
}
