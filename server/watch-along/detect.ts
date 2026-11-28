// Watch-Along detectors (spec, "The AI and code boundary"): GitHub repos,
// URLs, shell commands, CVE ids, product names and number claims, found by
// regex and a product dictionary kept here. One chip per item: every
// detection is normalized and DetectionSet keeps the first mention. No model.
import type { WatchDetection, WatchDetectionKind } from "../../shared/watch-along.ts";
import type { TranscriptSegment } from "./transcript-sources.ts";

/** Paths under github.com that are pages, not owners. */
const GITHUB_RESERVED = new Set([
  "about", "apps", "collections", "contact", "customer-stories", "enterprise", "events", "explore", "features", "login",
  "marketplace", "new", "notifications", "orgs", "organizations", "pricing", "pulls", "issues", "search", "security",
  "settings", "signup", "site", "sponsors", "team", "topics", "trending", "users",
]);

const TLDS = "com|io|ai|dev|org|net|app|co|sh|gg|xyz|tech|so|me|cloud|tv|us|uk|de";
const URL_WRITTEN = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;
const URL_BARE = new RegExp(`(?<![@\\w./-])(?:www\\.)?[a-z0-9][a-z0-9-]*(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})\\b(?:/[^\\s<>"'\`)\\]]*)?`, "gi");
const URL_SPOKEN = new RegExp(`\\b([a-z0-9][a-z0-9-]{1,62})\\s+dot\\s+(${TLDS})\\b`, "gi");
const GITHUB_SPOKEN = /\bgithub(?:\s+dot\s+com|\.com)?\s+slash\s+([a-z0-9-]{1,39})\s+slash\s+([a-z0-9._-]{1,100})/gi;
const CVE = /\bCVE[-\s]?(\d{4})[-\s](\d{4,7})\b/gi;

const COMMAND_HEADS = [
  "sudo", "npx", "bunx", "uvx", "pnpm dlx", "pnpm add", "pnpm install", "pnpm create", "npm install", "npm i", "npm create",
  "npm init", "yarn add", "yarn create", "yarn dlx", "bun add", "bun install", "bun create", "pip install", "pip3 install",
  "pipx install", "uv pip install", "uv tool install", "uv add", "brew install", "cargo install", "go install", "git clone",
  "docker run", "docker pull", "docker compose up", "ollama run", "ollama pull", "helm install", "kubectl apply", "curl", "wget",
];
const COMMAND_HEAD = new RegExp(`(?:^|[\\s\`$>(])((?:${COMMAND_HEADS.map((head) => head.replace(/ /g, "\\s+")).join("|")}))(?=\\s)`, "gi");
/** Words that end a command said in a sentence. */
const COMMAND_STOP = new Set(["and", "then", "which", "that", "so", "you", "we", "it", "this", "will", "to", "in", "on", "for", "with", "from", "is", "are", "or", "but", "if", "when"]);
const COMMAND_TOKEN = /^[\w@./:=~+%-]+$/;
const COMMAND_MAX_TOKENS = 8;

const NUMBER = /(?:\b\d[\d,.]*\s*(?:%|x\b|k\b|m\b|b\b)?|\b(?:half|double|twice|triple|ten|twenty|thirty|fifty|hundred|thousand|million|billion)\b)/i;
const CLAIM_CUE = /(?:%|\bpercent\b|\b\d+(?:\.\d+)?\s*x\b|\btimes\s+(?:faster|cheaper|better|more|less|smaller|bigger)\b|\bfaster\b|\bcheaper\b|\bslower\b|\bcuts?\b|\breduc\w*|\bincreas\w*|\bboost\w*|\bsav(?:e|es|ed|ing)\b|\bdrops?\b|\bbetter\b|\bfewer\b|\bless\b|\bmore than\b|\bguarantee\w*|\balways\b|\bnever\b)/i;
/** Words that make a sentence sound like a claim even without a number
 * (spec, "Cost controls", quiet mode). */
const CLAIM_WORDS = /\b(?:faster|cheaper|always|never|guarantee[sd]?|best|fastest|cheapest|only)\b/i;

interface Product {
  name: string;
  aliases?: readonly string[];
  /** Match only as written: the name is also a common word. */
  caseSensitive?: boolean;
}

/** Products we watch for, mostly our stack, our vendors and the AI tools a
 * video is likely to name. Keep names as the vendor writes them. */
export const PRODUCT_DICTIONARY: readonly Product[] = Object.freeze([
  { name: "PostgreSQL", aliases: ["Postgres"] }, { name: "MySQL" }, { name: "SQLite" }, { name: "Redis" }, { name: "MongoDB" },
  { name: "Supabase" }, { name: "Kubernetes", aliases: ["k8s"] }, { name: "Docker" }, { name: "Terraform" }, { name: "Ansible" },
  { name: "AWS", caseSensitive: true }, { name: "Azure" }, { name: "Google Cloud", aliases: ["GCP"] }, { name: "Cloudflare" },
  { name: "Vercel" }, { name: "Railway", caseSensitive: true }, { name: "Netlify" }, { name: "GitHub Actions" }, { name: "GitLab" },
  { name: "Jenkins" }, { name: "Datto" }, { name: "Kaseya" }, { name: "Autotask" }, { name: "ConnectWise" }, { name: "NinjaOne" },
  { name: "N-able" }, { name: "SentinelOne" }, { name: "CrowdStrike", aliases: ["Falcon"] }, { name: "Huntress" },
  { name: "Microsoft 365", aliases: ["Office 365", "M365"] }, { name: "Entra ID", aliases: ["Azure AD", "Azure Active Directory"] },
  { name: "Intune" }, { name: "Microsoft Defender" }, { name: "Okta" }, { name: "Duo", caseSensitive: true }, { name: "Fortinet", aliases: ["FortiGate", "FortiOS"] },
  { name: "Palo Alto Networks", aliases: ["PAN-OS"] }, { name: "SonicWall" }, { name: "Cisco" }, { name: "Ubiquiti", aliases: ["UniFi"] },
  { name: "Meraki" }, { name: "VMware", aliases: ["ESXi", "vCenter"] }, { name: "Hyper-V" }, { name: "Proxmox" }, { name: "Veeam" },
  { name: "Splunk" }, { name: "Elasticsearch" }, { name: "Wazuh" }, { name: "Sentry", caseSensitive: true }, { name: "Datadog" },
  { name: "Grafana" }, { name: "Prometheus", caseSensitive: true }, { name: "Slack", caseSensitive: true }, { name: "Zoom", caseSensitive: true },
  { name: "Microsoft Teams" }, { name: "Notion", caseSensitive: true }, { name: "Jira" }, { name: "Confluence", caseSensitive: true },
  { name: "Salesforce" }, { name: "HubSpot" }, { name: "QuickBooks" }, { name: "Stripe", caseSensitive: true }, { name: "Shopify" },
  { name: "WordPress" }, { name: "ChatGPT" }, { name: "OpenAI" }, { name: "Claude", caseSensitive: true }, { name: "Claude Code" },
  { name: "Gemini", caseSensitive: true }, { name: "Grok", caseSensitive: true }, { name: "Llama", caseSensitive: true }, { name: "Ollama" },
  { name: "LM Studio" }, { name: "LangChain" }, { name: "LlamaIndex" }, { name: "Hugging Face" }, { name: "Cursor", caseSensitive: true },
  { name: "GitHub Copilot", aliases: ["Copilot"] }, { name: "Codex", caseSensitive: true }, { name: "Model Context Protocol", aliases: ["MCP"] },
  { name: "n8n" }, { name: "Zapier" }, { name: "Ivanti" }, { name: "Citrix" }, { name: "MOVEit" }, { name: "Exchange Server" },
  { name: "Windows Server" }, { name: "Node.js" }, { name: "Next.js" }, { name: "React", caseSensitive: true }, { name: "Electron", caseSensitive: true },
]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PRODUCT_MATCHERS = PRODUCT_DICTIONARY.map((product) => ({
  name: product.name,
  pattern: new RegExp(`(?<![\\w-])(?:${[product.name, ...(product.aliases ?? [])].map(escape).join("|")})(?![\\w-])`, product.caseSensitive ? "g" : "gi"),
}));

const trimTrailing = (text: string) => text.replace(/[.,;:!?'")\]]+$/, "");

/** owner/repo, lowercase, without .git; null for a page that is not a repo. */
export function githubRepo(owner: string, repo: string): string | null {
  const cleanRepo = trimTrailing(repo).replace(/\.git$/i, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38})$/i.test(owner) || GITHUB_RESERVED.has(owner.toLowerCase())) return null;
  if (!/^[\w.-]{1,100}$/.test(cleanRepo) || cleanRepo === "." || cleanRepo === "..") return null;
  return `${owner.toLowerCase()}/${cleanRepo.toLowerCase()}`;
}

/** host/path without scheme, www or a trailing slash; the host lowercase.
 * Null when it is not a usable URL. */
export function normalizeUrl(raw: string): string | null {
  const text = trimTrailing(raw.trim());
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!url.hostname.includes(".")) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = `${url.pathname}${url.search}`.replace(/\/+$/, "");
  return `${host}${path === "/" ? "" : path}`;
}

/** A URL on github.com that names a repo becomes a repo detection. */
function urlDetection(raw: string): { kind: WatchDetectionKind; value: string } | null {
  const value = normalizeUrl(raw);
  if (!value) return null;
  const github = /^github\.com\/([^/]+)\/([^/?#]+)/.exec(value);
  if (github) {
    const repo = githubRepo(github[1]!, github[2]!);
    if (repo) return { kind: "github-repo", value: repo };
  }
  return { kind: "url", value };
}

const PIPE_TO_SHELL = /^\s+((?:-\S+\s+)*\S+(?:\s+-\S+)*)\s*\|\s*(sudo\s+)?((?:ba|z)?sh)\b/;

function commandAt(text: string, headEnd: number, head: string): string | null {
  const normalizedHead = head.toLowerCase().replace(/\s+/g, " ");
  // curl or wget counts only when piped to a shell: an install, not a fetch.
  if (normalizedHead === "curl" || normalizedHead === "wget") {
    const piped = PIPE_TO_SHELL.exec(text.slice(headEnd));
    return piped ? `${normalizedHead} ${trimTrailing(piped[1]!)} | ${piped[2] ?? ""}${piped[3]}` : null;
  }
  const kept: string[] = [];
  for (const token of text.slice(headEnd).split(/\s+/).filter(Boolean)) {
    const clean = token.replace(/[.,;!?]+$/, "");
    if (!clean || !COMMAND_TOKEN.test(clean) || COMMAND_STOP.has(clean.toLowerCase())) break;
    kept.push(clean);
    if (clean !== token || kept.length >= COMMAND_MAX_TOKENS) break;
  }
  if (!kept.length) return null;
  const rest = kept.join(" ");
  // "sudo" counts only in front of a command we know.
  if (normalizedHead === "sudo" && !COMMAND_HEADS.some((known) => known !== "sudo" && `${rest} `.toLowerCase().startsWith(`${known} `))) return null;
  return `${normalizedHead} ${rest}`;
}

function sentences(text: string): Array<{ text: string; start: number }> {
  const out: Array<{ text: string; start: number }> = [];
  const pattern = /[^.!?]+(?:[.!?](?!\d)|$)+/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const trimmed = match[0].trim();
    if (trimmed) out.push({ text: trimmed, start: match.index + match[0].indexOf(trimmed) });
  }
  return out;
}

/** A number said with a comparison or a promise: "cuts token cost by 90
 * percent", "10x faster". */
export function isNumberClaim(sentence: string): boolean {
  return NUMBER.test(sentence) && CLAIM_CUE.test(sentence);
}

/** Claim-like for quiet mode: a number claim, or claim words alone. */
export function isClaimLike(sentence: string): boolean {
  return isNumberClaim(sentence) || CLAIM_WORDS.test(sentence);
}

interface Found {
  kind: WatchDetectionKind;
  value: string;
  index: number;
}

/** Every detection in one piece of text, in order of position. `index` is
 * the character offset of the match. */
export function detectInText(text: string): Found[] {
  const found: Found[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (start: number, end: number) => taken.some(([a, b]) => start < b && end > a);
  const push = (kind: WatchDetectionKind, value: string, start: number, end: number) => {
    found.push({ kind, value, index: start });
    taken.push([start, end]);
  };
  for (const match of text.matchAll(GITHUB_SPOKEN)) {
    const repo = githubRepo(match[1]!, match[2]!);
    if (repo) push("github-repo", repo, match.index, match.index + match[0].length);
  }
  for (const pattern of [URL_WRITTEN, URL_BARE]) {
    for (const match of text.matchAll(pattern)) {
      if (overlaps(match.index, match.index + match[0].length)) continue;
      const detection = urlDetection(match[0]);
      if (detection) push(detection.kind, detection.value, match.index, match.index + match[0].length);
    }
  }
  for (const match of text.matchAll(URL_SPOKEN)) {
    if (overlaps(match.index, match.index + match[0].length)) continue;
    const value = normalizeUrl(`${match[1]}.${match[2]}`);
    if (value) push("url", value, match.index, match.index + match[0].length);
  }
  for (const match of text.matchAll(CVE)) push("cve", `CVE-${match[1]}-${match[2]}`, match.index, match.index + match[0].length);
  for (const match of text.matchAll(COMMAND_HEAD)) {
    const start = match.index + match[0].indexOf(match[1]!);
    const command = commandAt(text, start + match[1]!.length, match[1]!);
    if (command && !found.some((item) => item.kind === "command" && start < item.index + item.value.length && item.index <= start)) {
      found.push({ kind: "command", value: command, index: start });
    }
  }
  for (const { name, pattern } of PRODUCT_MATCHERS) {
    for (const match of text.matchAll(pattern)) {
      if (!overlaps(match.index, match.index + match[0].length)) found.push({ kind: "product", value: name, index: match.index });
    }
  }
  for (const sentence of sentences(text)) {
    if (isNumberClaim(sentence.text)) found.push({ kind: "number-claim", value: sentence.text.slice(0, 240), index: sentence.start });
  }
  return found.toSorted((a, b) => a.index - b.index);
}

/** Detections in transcript segments, each at the time of the segment it
 * starts in. Segments are joined first so a command or URL split across
 * caption lines is still found. */
export function detectInSegments(segments: readonly TranscriptSegment[]): WatchDetection[] {
  let text = "";
  const starts: Array<{ offset: number; atMs: number }> = [];
  for (const segment of segments) {
    if (text) text += " ";
    starts.push({ offset: text.length, atMs: segment.startMs });
    text += segment.text.replace(/\s+/g, " ").trim();
  }
  return detectInText(text).map((item) => ({
    kind: item.kind,
    value: item.value,
    atMs: starts.findLast((start) => start.offset <= item.index)?.atMs ?? 0,
    from: "transcript" as const,
  }));
}

/** Detections in the video's description or chapter list, at time 0. */
export function detectInMetadata(text: string, from: "description" | "chapters"): WatchDetection[] {
  return detectInText(text).map((item) => ({ kind: item.kind, value: item.value, atMs: 0, from }));
}

/** The key that makes two detections the same chip. */
export function detectionKey(detection: Pick<WatchDetection, "kind" | "value">): string {
  const value = detection.kind === "number-claim"
    ? detection.value.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim()
    : detection.value.toLowerCase();
  return `${detection.kind}:${value}`;
}

/** One chip per item for a session: the first mention is kept. */
export class DetectionSet {
  private readonly byKey = new Map<string, WatchDetection>();

  /** Add detections; returns only the ones that were new. */
  add(detections: readonly WatchDetection[]): WatchDetection[] {
    const added: WatchDetection[] = [];
    for (const detection of detections) {
      const key = detectionKey(detection);
      if (this.byKey.has(key)) continue;
      this.byKey.set(key, { ...detection });
      added.push({ ...detection });
    }
    return added;
  }

  list(): WatchDetection[] {
    return [...this.byKey.values()].map((detection) => ({ ...detection }));
  }
}
