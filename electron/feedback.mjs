// In-app "Send feedback": one report, posted to Chibitek's feedback intake in
// Stiki (auth.example.invalid/api/feedback) as platform `atomic`. Stiki forwards
// it to the Mochii Feedback project, where people triage it and the AI bug
// fixer opens a fix as a pull request in chibitek/atomic.
//
// Atomic has no Stiki sign-in, so the report goes through Stiki's unverified
// app intake: rate limited, marked unverified, and a reported bug waits for a
// person before the AI fixer picks it up (Stiki docs/FEEDBACK_MOCHII_BRIDGE_CONTRACT.md).
//
// This module is pure (no Electron import) so validation, payload shape and
// redaction stay unit-testable; main.mjs gathers app facts, the screenshot and
// the diagnostics report, and owns the IPC.
import { redactSecretsInLine } from "./diagnostics.mjs";

export const FEEDBACK_ORIGIN = "https://auth.example.invalid";
export const FEEDBACK_PLATFORM = "atomic";
export const FEEDBACK_TYPES = ["bug", "idea"];
export const MAX_DESCRIPTION_CHARS = 8_000;
export const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;

const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Check what the renderer sent. Throws a plain sentence the form can show. */
export function validateFeedbackInput(input) {
  const source = input && typeof input === "object" ? input : {};
  const type = FEEDBACK_TYPES.includes(source.type) ? source.type : null;
  if (!type) throw new Error("Choose Bug or Idea.");
  const description = text(source.description, MAX_DESCRIPTION_CHARS);
  if (description.length < 3) throw new Error("Describe what happened before sending.");
  const rawEmail = text(source.email, 254).toLowerCase();
  if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) throw new Error("That email address does not look right.");
  const screenshotDataUrl = source.includeScreenshot === true && typeof source.screenshotDataUrl === "string"
    ? source.screenshotDataUrl
    : null;
  return {
    type,
    description,
    email: rawEmail || null,
    screenshotDataUrl,
    includeDiagnostics: source.includeDiagnostics === true,
  };
}

/** The PNG bytes behind a screenshot data URL, or null when it is not one we
 * produced (wrong type, malformed, or over the size limit). */
export function screenshotBytes(dataUrl) {
  const match = typeof dataUrl === "string" ? PNG_DATA_URL.exec(dataUrl) : null;
  if (!match) return null;
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length === 0 || bytes.length > MAX_SCREENSHOT_BYTES) return null;
  return bytes;
}

/** The first line of the description, short enough for a task title. */
export function feedbackTitle(description) {
  const firstLine = String(description ?? "").split(/\r?\n/).find((line) => line.trim()) ?? "";
  const clean = redactSecretsInLine(firstLine.trim()).replace(/\s+/g, " ");
  if (!clean) return "Atomic feedback";
  return clean.length > 100 ? `${clean.slice(0, 97).trimEnd()}...` : clean;
}

/** "Atomic/0.1.125 (macOS 15.1; arm64; beta)" */
export function feedbackUserAgent(appInfo = {}) {
  const os = [appInfo.os, appInfo.osVersion].filter(Boolean).join(" ") || "unknown OS";
  return `Atomic/${appInfo.version || "unknown"} (${os}; ${appInfo.arch || "unknown arch"}; ${appInfo.releaseRing || "stable"})`;
}

/** The report text: what the person wrote, secrets masked, then the facts a
 * fixer needs. Mochii shows this text on the task, so the environment block
 * is readable without opening any attachment. */
export function feedbackMessage(description, appInfo = {}) {
  const facts = [
    `App: Atomic ${appInfo.version || "unknown"} (${appInfo.surface || "desktop"})`,
    `OS: ${[appInfo.os, appInfo.osVersion].filter(Boolean).join(" ") || "unknown"}, ${appInfo.arch || "unknown arch"}`,
    `Release ring: ${appInfo.releaseRing || "stable"}`,
    appInfo.locale ? `Language: ${appInfo.locale}` : null,
  ].filter(Boolean);
  const body = String(description ?? "").split(/\r?\n/).map((line) => redactSecretsInLine(line)).join("\n").trim();
  return `${body}\n\n---\n${facts.join("\n")}`;
}

export function feedbackClientContext(appInfo = {}) {
  const context = {
    client: appInfo.surface === "ios" ? "atomic-ios" : "atomic-desktop",
    app_version: appInfo.version,
    os: appInfo.os,
    os_version: appInfo.osVersion,
    arch: appInfo.arch,
    release_ring: appInfo.releaseRing || "stable",
    locale: appInfo.locale,
    surface: appInfo.surface || "desktop",
  };
  return Object.fromEntries(Object.entries(context).filter(([, value]) => typeof value === "string" && value));
}

/** The JSON body for POST /api/feedback. */
export function buildFeedbackPayload({ input, appInfo = {}, screenshotUrl = null, attachments = [] }) {
  return {
    type: input.type === "idea" ? "feature" : "bug",
    title: feedbackTitle(input.description),
    message: feedbackMessage(input.description, appInfo),
    platform: FEEDBACK_PLATFORM,
    url: `atomic://${appInfo.surface || "desktop"}`,
    user_agent: feedbackUserAgent(appInfo),
    page_title: "Atomic",
    route_path: appInfo.route || null,
    screenshot_url: screenshotUrl,
    attachments: attachments.length ? attachments : undefined,
    client_context: feedbackClientContext(appInfo),
    reporter_email: input.email || undefined,
  };
}

async function readError(response) {
  try {
    const body = await response.json();
    if (body && typeof body.error === "string" && body.error.trim()) return body.error.trim();
  } catch {}
  return `The feedback service answered ${response.status}.`;
}

async function upload(fetchImpl, origin, { bytes, name, mimeType }) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType }), name);
  form.append("platform", FEEDBACK_PLATFORM);
  const response = await fetchImpl(`${origin}/api/feedback/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(await readError(response));
  const body = await response.json();
  if (!body || typeof body.url !== "string") throw new Error("The feedback service did not return the uploaded file.");
  return { url: body.url, name: body.name ?? name, size: body.size ?? bytes.length, mimeType: body.mimeType ?? mimeType };
}

/**
 * Send one report. `diagnostics` is called only when the person ticked
 * "Attach diagnostics"; it returns the already-redacted report text. Resolves
 * { id } on success and throws a sentence the form can show on failure.
 */
export async function submitFeedback({ input: rawInput, appInfo = {}, diagnostics = null, fetchImpl = fetch, origin = FEEDBACK_ORIGIN }) {
  const input = validateFeedbackInput(rawInput);
  let screenshotUrl = null;
  const attachments = [];
  const png = input.screenshotDataUrl ? screenshotBytes(input.screenshotDataUrl) : null;
  if (input.screenshotDataUrl && !png) throw new Error("The screenshot could not be attached. Turn it off and send again.");
  if (png) {
    const uploaded = await upload(fetchImpl, origin, { bytes: png, name: "atomic-screenshot.png", mimeType: "image/png" });
    screenshotUrl = uploaded.url;
  }
  if (input.includeDiagnostics && typeof diagnostics === "function") {
    const report = await diagnostics();
    if (typeof report === "string" && report.trim()) {
      // buildDiagnosticsReport already redacts; mask again so a future
      // collector mistake still cannot ship a credential.
      const safe = report.split(/\r?\n/).map((line) => redactSecretsInLine(line)).join("\n");
      attachments.push(await upload(fetchImpl, origin, {
        bytes: Buffer.from(safe, "utf8"),
        name: "atomic-diagnostics.txt",
        mimeType: "text/plain",
      }));
    }
  }
  const response = await fetchImpl(`${origin}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(buildFeedbackPayload({ input, appInfo, screenshotUrl, attachments })),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(await readError(response));
  const body = await response.json().catch(() => ({}));
  return { id: typeof body?.id === "string" ? body.id : null };
}
