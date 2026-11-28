// Try the next model before the first byte reaches the harness, never after
// (docs/specs/atomic-model-source, Testing strategy). Pure apart from the
// `send` it is handed, so tests drive it with a fake upstream.
import { classifyEngineFailure } from "../engine-failure.ts";

const REST_MS = 10 * 60_000;

/** Statuses that mean "this model cannot answer right now", worth the next one. */
export function failsOver(status: number, body: string): boolean {
  if (status === 401 || status === 402 || status === 403 || status === 404 || status === 408 || status === 429 || status >= 500) return true;
  return status >= 400 && classifyEngineFailure(body) !== null;
}

/** A model that hit a limit rests a while, so the next request starts lower. */
export class GatewayRests {
  private readonly until = new Map<string, number>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  rest(model: string, ms = REST_MS): void { this.until.set(model, this.now() + ms); }
  resting = (model: string): boolean => (this.until.get(model) ?? 0) > this.now();
}

export type Answer =
  | { ok: true; model: string; response: Response; failovers: string[] }
  | { ok: false; status: number; error: string; failovers: string[] };

export async function firstAnswer(models: readonly string[], send: (model: string) => Promise<Response>, rests?: GatewayRests, gone?: AbortSignal): Promise<Answer> {
  const failovers: string[] = [];
  let last: { status: number; error: string } = { status: 404, error: "No model is available behind Atomic right now. Start Ollama, or sign in to Ollama for its cloud models." };
  for (const model of models) {
    let response: Response;
    try {
      response = await send(model);
    } catch (error) {
      failovers.push(model);
      // The caller hung up: there is no one left to try the next model for.
      if (gone?.aborted) return { ok: false, status: 499, error: "The caller went away.", failovers };
      last = { status: 502, error: `Ollama did not answer (${(error as Error).message}).` };
      continue;
    }
    if (response.ok) return { ok: true, model, response, failovers };
    const body = await response.text().catch(() => "");
    if (!failsOver(response.status, body)) return { ok: true, model, response: new Response(body, { status: response.status, headers: response.headers }), failovers };
    if (response.status === 429 || response.status === 402) rests?.rest(model);
    failovers.push(model);
    last = { status: response.status, error: `${model} could not answer (${response.status}).` };
  }
  return { ok: false, ...last, failovers };
}
