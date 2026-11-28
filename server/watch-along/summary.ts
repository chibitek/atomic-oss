// The end-of-video summary (plan Task 14; spec "Data model", WatchSummary).
// The model writes features, an enable-in-our-stack plan and notes from the
// session's comments, claims and detections; code checks the shape, adds the
// skipped stretches, and builds the one Nexus record (decision 9: summary,
// comments, claim cards, detections and short quotes, never the transcript).
import { formatVideoTime, type WatchClaim, type WatchDetection } from "../../shared/watch-along.ts";

export const SUMMARY_MAX_CHARS = 12_000;
const QUOTE_MAX_CHARS = 200;

export interface SummaryInput {
  videoId: string;
  comments: ReadonlyArray<{ atMs: number; text: string; claim?: WatchClaim }>;
  detections: readonly WatchDetection[];
  skipped: ReadonlyArray<[number, number]>;
}

export interface WatchSummary {
  features: string[];
  enablePlan: Array<{ item: string; where: string; effort: string }>;
  notes: string;
  /** What the feed shows and Nexus keeps. */
  markdown: string;
}

const range = ([start, end]: [number, number]) => `${formatVideoTime(start)} to ${formatVideoTime(end)}`;
const claimLine = (claim: WatchClaim) => `"${claim.quote.slice(0, QUOTE_MAX_CHARS)}" (${claim.verdict}: ${claim.reason})`;

function sessionNotes(input: SummaryInput): string {
  const comments = input.comments.map((comment) => `- ${formatVideoTime(comment.atMs)} ${comment.text.replace(/\s+/g, " ")}${comment.claim ? ` Claim: ${claimLine(comment.claim)}` : ""}`);
  const detections = input.detections.map((detection) => `- ${detection.kind}: ${detection.value} (${formatVideoTime(detection.atMs)})`);
  return [
    "Your comments during the video:",
    ...(comments.length ? comments : ["- none"]),
    "",
    "Detected in the video:",
    ...(detections.length ? detections : ["- none"]),
  ].join("\n");
}

/** The prompt for the summary. The session notes are Atomic's own record
 * of the watch, not the transcript. */
export function summaryPrompt(input: SummaryInput): string {
  return [
    `The person finished watching YouTube video ${input.videoId} with you in Atomic's Watch-Along. Write the end-of-video summary.`,
    "",
    sessionNotes(input),
    "",
    "Reply in Markdown with exactly these three sections and nothing before them:",
    "## Features",
    "- one line per feature, tool or technique the video showed",
    "## Enable in our stack",
    "- <what to enable> | <where in our stack> | <effort: small, medium or large>",
    "## Notes",
    "A few plain sentences: what held up, what did not, and what to check.",
    "",
    "Correct any earlier comment that turned out wrong. Do not use tools. Do not invent features the notes do not support.",
  ].join("\n");
}

function section(markdown: string, heading: string): string | null {
  const match = new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, "mi").exec(markdown);
  return match ? match[1]!.trim() : null;
}

const bullets = (text: string) => text.split("\n").map((line) => line.trim()).filter((line) => /^[-*]\s+\S/.test(line)).map((line) => line.replace(/^[-*]\s+/, "").trim());

/** Check the model's summary; null when it does not have the three sections
 * or at least one feature. The skipped stretches are added in code. */
export function parseSummary(reply: string, skipped: ReadonlyArray<[number, number]> = []): WatchSummary | null {
  const text = reply.trim();
  if (!text || text.length > SUMMARY_MAX_CHARS) return null;
  const features = section(text, "Features");
  const plan = section(text, "Enable in our stack");
  const notes = section(text, "Notes");
  if (features === null || plan === null || notes === null) return null;
  const featureList = bullets(features);
  if (!featureList.length) return null;
  const enablePlan = bullets(plan).flatMap((line) => {
    const [item, where, effort] = line.split("|").map((part) => part.trim());
    return item && where && effort ? [{ item, where, effort }] : [];
  });
  const skippedLines = skipped.length ? ["", "## Skipped", ...skipped.map((stretch) => `- ${range(stretch)}`)] : [];
  return {
    features: featureList,
    enablePlan,
    notes,
    markdown: [
      "## Features", ...featureList.map((feature) => `- ${feature}`),
      "", "## Enable in our stack", ...(enablePlan.length ? enablePlan.map((row) => `- ${row.item} | ${row.where} | ${row.effort}`) : ["- nothing to enable"]),
      "", "## Notes", notes,
      ...skippedLines,
    ].join("\n"),
  };
}

/** The one Nexus record for a session. */
export function nexusRecord(input: SummaryInput & { summary: WatchSummary; endedAtMs: number }): { title: string; content: string; result: string } {
  const link = `https://www.youtube.com/watch?v=${input.videoId}`;
  const claims = input.comments.flatMap((comment) => comment.claim ? [`- ${formatVideoTime(comment.atMs)} ${claimLine(comment.claim)}`] : []);
  return {
    title: `Watch-Along: YouTube video ${input.videoId}`,
    result: `${input.summary.features.length} features, ${input.summary.enablePlan.length} enable steps, ${input.comments.length} comments`,
    content: [
      `# Watch-Along: ${link}`,
      `Watched to ${formatVideoTime(input.endedAtMs)}.`,
      "",
      input.summary.markdown,
      "",
      "## Comments",
      ...(input.comments.length ? input.comments.map((comment) => `- ${formatVideoTime(comment.atMs)} ${comment.text.replace(/\s+/g, " ")}`) : ["- none"]),
      ...(claims.length ? ["", "## Claims", ...claims] : []),
      ...(input.detections.length ? ["", "## Detected", ...input.detections.map((detection) => `- ${detection.kind}: ${detection.value} (${formatVideoTime(detection.atMs)})`)] : []),
    ].join("\n"),
  };
}
