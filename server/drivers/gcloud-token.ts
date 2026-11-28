// Google Vertex AI's OpenAI-compatible endpoint takes only a Google Cloud
// OAuth access token (Vertex express-mode API keys work only on the native
// generateContent API). Atomic borrows the token the person's own gcloud
// sign-in already holds, `gcloud auth print-access-token`, and keeps it
// 45 minutes (Google issues them for 60). Nothing is stored: the token stays
// in memory, and signing out of gcloud stops Atomic too.
import { execFile } from "node:child_process";

export const GCLOUD_SIGNED_OUT = "Vertex AI needs the Google Cloud CLI signed in on this computer. Run \"gcloud auth login\", then try again.";
const KEEP_MS = 45 * 60_000;

export type TokenRunner = () => Promise<string>;

const runGcloud: TokenRunner = () => new Promise((resolve, reject) => {
  execFile("gcloud", ["auth", "print-access-token"], { timeout: 20_000, windowsHide: true }, (error, stdout) => {
    const token = String(stdout ?? "").trim();
    if (error || !token) return reject(new Error(GCLOUD_SIGNED_OUT));
    resolve(token);
  });
});

/** One cached token per account; a renewal in flight is shared. */
export function gcloudTokenCache(run: TokenRunner = runGcloud, now: () => number = Date.now): () => Promise<string> {
  let held: { token: string; until: number } | null = null;
  let renewing: Promise<string> | null = null;
  return async () => {
    if (held && held.until > now()) return held.token;
    renewing ??= run().then((token) => { held = { token, until: now() + KEEP_MS }; return token; }).finally(() => { renewing = null; });
    return renewing;
  };
}
