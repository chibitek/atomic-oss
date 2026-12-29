import { t } from "@/lib/i18n";

export class ApiError extends Error {
  readonly status: number;
  /** The parsed error body, for routes that answer with more than a message
   * (a threat scan's findings, for one). */
  readonly body: unknown;
  constructor(message: string, status: number, body?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

/** A request that got no answer in time. Named like the DOM's own timeout so
 * callers that already branch on `error.name === "TimeoutError"` keep working. */
export class ApiTimeoutError extends ApiError {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(t("api.timeout", { seconds: Math.max(1, Math.round(timeoutMs / 1000)) }), 0);
    this.name = "TimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export const DEFAULT_API_TIMEOUT_MS = 30_000;
export const LONG_API_TIMEOUT_MS = 10 * 60_000;

/** Large backup exports, uploads, previews and restores can transfer tens of
 * gigabytes and must never be aborted by a fixed client timeout. */
const UNLIMITED_ROUTE = /^\/api\/workspace-backup\/(?:export|upload|preview|restore|saved\/import)$/;

/** Routes that do real work before they answer (installs, uploads, backups,
 * restores, clones, engine and key tests, sign-in hand-offs, anything that
 * waits on a model or a bot). They get the long ceiling instead of 30 seconds
 * so a slow machine is not told a working request failed. */
const LONG_ROUTE = new RegExp(
  "/(?:workspace-backup|harness-import|local-models|local-computer|computer|browser|browser-engine|terminal|setup|fleet|"
  + "install|upload|export|restore|import|preview|pull-request|clone|provision|generate|test|cli-test|cli-candidates|"
  + "connect|reconnect|apply|claude-update|upgrade|sync|flush|run|rollback|scout|discover|refresh|sweep|intro|rebalance|"
  + "ask|interview|company-check|answer-checks|summary|save-to-nexus|join|families|resolve|respond|steer|edit|rotate|share|"
  + "share-to-chibi|always-allow)(?:[/?]|$)",
);

/** Sending a message can wait on the bot; reading a page of them must not. */
const LONG_WRITE = /\/(?:messages|tasks|bots|groups|routines)(?:[/?]|$)/;

/** Named routes the 30-second audit (Nov 2026) found waiting on slow work
 * whose path words above do not cover: a provider reload that disposes every
 * engine, a CLI sign-in, a network fetch, a git operation or a full scan.
 * [methods, exact path]; an empty method list means every method. */
const LONG_EXACT: ReadonlyArray<readonly [readonly string[], RegExp]> = [
  // saving provider settings or accounts awaits reloadProviders()
  [["PUT", "PATCH"], /^\/api\/config$/],
  [["POST", "PUT", "PATCH", "DELETE"], /^\/api\/provider-accounts(?:\/[^/]+(?:\/key)?)?$/],
  [["PATCH", "DELETE"], /^\/api\/instances\/[^/]+$/],
  [["PUT"], /^\/api\/engine-owners\/[^/]+$/],
  // an engine CLI's sign-in, sign-out and model list
  [["POST"], /^\/api\/instances\/[^/]+\/(?:refresh-models|auth\/(?:start|complete|sign-out))$/],
  [["GET"], /^\/api\/instances$/],
  // network: a Nexus import, the team library, GitHub, voice catalogs. The
  // Nexus status read and settings save stay at 30 s on purpose: the Memory
  // pane shows Retry instead of a blank pane (c17e62acc).
  [["POST"], /^\/api\/nexus-memory\/import-offer$/],
  [[], /^\/api\/team-library\/(?:catalog|github|teams\/[^/]+)$/],
  [["GET"], /^\/api\/repos\/github$/],
  [["GET"], /^\/api\/tts\/voices$/],
  // git worktree removal, and search and usage, which read every row
  [["POST"], /^\/api\/repos\/worktrees\/[^/]+\/remove$/],
  [["GET"], /^\/api\/(?:search|usage)$/],
];

export function defaultApiTimeoutMs(path: string, method = "GET"): number | null {
  const route = path.split("?")[0]!;
  if (UNLIMITED_ROUTE.test(route)) return null;
  if (LONG_ROUTE.test(route)) return LONG_API_TIMEOUT_MS;
  const verb = method.toUpperCase();
  if (LONG_EXACT.some(([methods, pattern]) => (methods.length === 0 || methods.includes(verb)) && pattern.test(route))) return LONG_API_TIMEOUT_MS;
  const write = !/^(?:GET|HEAD)$/i.test(method);
  return write && LONG_WRITE.test(route) ? LONG_API_TIMEOUT_MS : DEFAULT_API_TIMEOUT_MS;
}

/** `timeoutMs` overrides the default; `null` turns the timeout off. A caller
 * that brings its own `signal` and no `timeoutMs` owns cancellation itself. */
export type ApiInit = RequestInit & { timeoutMs?: number | null };

export function createApi(fetcher: (path: string, init: RequestInit) => Promise<Response>) {
  return async function api<T = any>(path: string, init?: ApiInit): Promise<T> {
    const { timeoutMs, signal, ...rest } = init ?? {};
    const limit = timeoutMs === undefined ? (signal ? null : defaultApiTimeoutMs(path, rest.method)) : timeoutMs;
    const deadline = limit === null ? null : new AbortController();
    const timer = deadline && limit !== null ? setTimeout(() => deadline.abort(), limit) : undefined;
    const timedOut = () => Boolean(deadline?.signal.aborted) && !signal?.aborted;
    try {
      const res = await fetcher(path, {
        headers: { "content-type": "application/json" },
        ...rest,
        signal: deadline ? (signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal) : signal,
      });
      const body = await res.json().catch(() => ({}));
      if (timedOut()) throw new ApiTimeoutError(limit!);
      if (!res.ok) throw new ApiError(body.error ?? `${res.status} ${res.statusText}`, res.status, body);
      return body;
    } catch (error) {
      if (timedOut() && !(error instanceof ApiError)) throw new ApiTimeoutError(limit!);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

export const api = createApi((path, init) => fetch(path, init));
