// M0 spike probe (docs/chibitek/watch-along/m0-spike.md, item c): fetch the
// public transcript for one or more videos through the same provider code the
// MVP will use, and print timings and counts. Measurement only; never run in
// the app. Prints no transcript text beyond a short sample per video.
//
//   node --experimental-strip-types scripts/spikes/watch-along/transcript-probe.ts [--app-client] <videoId> [...]
import { fetchPublicTranscript, PublicTranscriptError } from "../../../server/watch-along/youtube-public-transcript.ts";

const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const args = process.argv.slice(2);
const allowAppClient = args.includes("--app-client");
const ids = args.filter((arg) => !arg.startsWith("--"));
if (!ids.length) {
  console.error("usage: transcript-probe.ts <videoId> [...]");
  process.exit(2);
}

const rows: Array<Record<string, unknown>> = [];
for (const videoId of ids) {
  const started = performance.now();
  try {
    const result = await fetchPublicTranscript({ videoId, language: "en" }, { fetch: (url, init) => fetch(url, init), userAgent: USER_AGENT, allowAppClient });
    const last = result.segments.at(-1);
    rows.push({
      videoId,
      ok: true,
      path: result.trace.path,
      segments: result.segments.length,
      words: result.segments.reduce((sum, segment) => sum + segment.text.split(/\s+/).length, 0),
      coversS: last ? Math.round(last.endMs / 1000) : 0,
      pageMs: Math.round(result.trace.pageMs),
      transcriptMs: Math.round(result.trace.transcriptMs),
      totalMs: Math.round(performance.now() - started),
      tried: result.trace.tried,
      sample: result.segments[0]?.text.slice(0, 60),
    });
  } catch (error) {
    rows.push({ videoId, ok: false, reason: error instanceof PublicTranscriptError ? error.reason : String(error), tried: error instanceof PublicTranscriptError ? error.tried : [], totalMs: Math.round(performance.now() - started) });
  }
}
console.log(JSON.stringify(rows, null, 2));
