// Generated titles for fresh threads. Apple Intelligence names the thread on
// this Mac when it can (free, private, no subscription use); the engine that
// answers the thread is the fallback, and only when LLM titles are switched on.
import { titleFromLlm } from "./store.ts";

export interface TitleProvider {
  generateText?: (prompt: string, options?: { signal?: AbortSignal }) => Promise<string>;
}

/** One provider's cheap one-shot, parsed. Null whenever that call cannot
 * run, runs long, or `parse` rejects the answer. */
export async function askOneShot(
  provider: TitleProvider,
  prompt: string,
  parse: (reply: string) => string | null,
  timeoutMs = 10_000,
): Promise<string | null> {
  if (!provider.generateText) return null;
  const expiry = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // the race caps the wait; the signal aborts the provider call itself,
    // which every generateText driver that can honor it does
    const reply = await Promise.race([
      provider.generateText(prompt, { signal: expiry.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expiry.abort();
          reject(new Error("one-shot timed out"));
        }, timeoutMs);
      }),
    ]);
    return parse(reply);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A short title from one provider's cheap one-shot. Null whenever that call
 * cannot run, runs long, or answers with something that is not a plain short
 * title; the caller keeps the snippet it already applied. */
export async function generateThreadTitle(provider: TitleProvider, text: string, timeoutMs = 10_000): Promise<string | null> {
  const prompt = [
    "Name the conversation that begins with the message below.",
    "Reply with only a short title: 3 to 6 words, plain text, no quotes, no trailing period.",
    "Message:",
    text.trim().slice(0, 1_500),
  ].join("\n");
  return askOneShot(provider, prompt, titleFromLlm, timeoutMs);
}

export interface TitleRoute {
  /** Apple Intelligence, when on-device helpers are on and the engine exists. */
  onDevice?: TitleProvider | null;
  /** The thread's own engine, when LLM thread titles are on. */
  fallback?: TitleProvider | null;
}

export const canTitle = (route: TitleRoute) => Boolean(route.onDevice?.generateText || route.fallback?.generateText);

/** On device first; the fallback only when that is absent, fails or answers junk. */
export async function routedOneShot(route: TitleRoute, ask: (provider: TitleProvider) => Promise<string | null>): Promise<string | null> {
  if (route.onDevice?.generateText) {
    const answer = await ask(route.onDevice);
    if (answer) return answer;
  }
  return route.fallback?.generateText ? ask(route.fallback) : null;
}

export function routedThreadTitle(route: TitleRoute, text: string, timeoutMs?: number): Promise<string | null> {
  return routedOneShot(route, (provider) => generateThreadTitle(provider, text, timeoutMs));
}
