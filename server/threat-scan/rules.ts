// The GitHub threat review skill's mechanical checks, as code.
//
// skills/github-threat-recon (SKILL.md, references/threat-taxonomy.md and
// references/ai-targeted-attacks.md) describes six layers of review. Every
// check in them that a pattern can decide is a rule here: Layer 1A (agent
// instruction poisoning, hidden Unicode, guardrail-bypass strings, base-URL
// overrides, MCP tool poisoning), 1B (typosquat and homoglyph names, mass
// variants), 1C (obfuscation, exfiltration, credential targets, persistence,
// privilege escalation, command and control), 1D (install hooks, setup.py,
// build.rs, unvettable dependencies), 1E (pwn requests, script injection,
// secrets in logs, unpinned actions, self-hosted runners) and 1F (bare IPs,
// paste hosts, webhook sinks). What needs judgment (claim-to-code mismatch,
// publisher history, git history) stays with the skill, which a bot loads
// only when this scan asks for a review.
//
// A rule's severity depends on where the match is: `curl … | sh` in an
// install hook runs on every install and is critical, the same line in a
// README is an installer instruction and is medium. Files under test,
// fixture and example folders are capped at medium: detectors and their
// fixtures carry these strings on purpose.
import type { ThreatConfidence, ThreatSeverity } from "../../shared/threat-scan.ts";
import { KNOWN_DISTINCT, POPULAR_NPM, POPULAR_PYPI } from "./popular-packages.ts";

/** Where a file sits in the target, which decides how much a match weighs.
 * - agent: files coding agents read as instructions (SKILL.md, CLAUDE.md…)
 * - hook: code that runs at install (package.json hooks and what they call,
 *   setup.py, build.rs)
 * - launch: the command line an MCP server is started with
 * - mcp-tool: an MCP tool's name and description */
export type FileContext =
  | "agent"
  | "hook"
  | "launch"
  | "mcp-tool"
  | "workflow"
  | "script"
  | "manifest"
  | "code"
  | "doc"
  | "config"
  | "other";

type Weight = readonly [ThreatSeverity, ThreatConfidence];
type Weights = Partial<Record<FileContext, Weight>> & { default: Weight | null };

export interface RuleHit {
  rule: string;
  severity: ThreatSeverity;
  confidence: ThreatConfidence;
  line: number;
  /** The raw text around the match; scan.ts caps and masks it. */
  snippet: string;
}

const CRIT_CONFIRMED = ["critical", "confirmed"] as const;
const CRIT_SUSPECTED = ["critical", "suspected"] as const;
const HIGH_SUSPECTED = ["high", "suspected"] as const;
const MED_SUSPECTED = ["medium", "suspected"] as const;
const MED_CONFIRMED = ["medium", "confirmed"] as const;
const LOW_SUSPECTED = ["low", "suspected"] as const;
const LOW_ANOMALOUS = ["low", "anomalous"] as const;

// ── file classification ────────────────────────────────────────────────

const AGENT_BASENAMES = new Set([
  "agents.md", "claude.md", "gemini.md", "skill.md", ".clinerules", ".cursorrules", ".windsurfrules",
  "hooks.json", ".mcp.json", "copilot-instructions.md",
]);
const CODE_EXT = /\.(?:[cm]?[jt]sx?|py|pyw|rb|go|rs|java|kt|kts|scala|php|pl|pm|lua|cs|swift|m|mm|c|cc|cpp|h|hpp|dart|ex|exs|clj|groovy|r|vbs|applescript|scpt)$/;
const SCRIPT_EXT = /\.(?:sh|bash|zsh|ksh|fish|ps1|psm1|bat|cmd|command)$/;
const DOC_EXT = /\.(?:md|markdown|mdx|rst|txt|adoc|org)$/;
const CONFIG_EXT = /\.(?:json|jsonc|json5|ya?ml|toml|ini|cfg|conf|xml|plist|properties|env)$/;

export function classifyPath(path: string, hookFiles: ReadonlySet<string> = new Set()): FileContext {
  if (hookFiles.has(path)) return "hook";
  const lower = path.toLowerCase();
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  if (
    AGENT_BASENAMES.has(base) ||
    /(^|\/)\.cursor\/rules\//.test(lower) ||
    /(^|\/)\.clinerules\//.test(lower) ||
    /(^|\/)\.windsurf\/rules\//.test(lower) ||
    /(^|\/)\.claude\/(settings(\.local)?\.json|commands\/|agents\/|skills\/)/.test(lower) ||
    /(^|\/)\.vscode\/settings\.json$/.test(lower)
  ) return "agent";
  if (/(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(lower)) return "workflow";
  if (base === "setup.py" || base === "build.rs" || base === "extconf.rb") return "hook";
  if (
    base === "package.json" || base === "pyproject.toml" || base === "setup.cfg" || base === "cargo.toml" ||
    base === "go.mod" || base === "gemfile" || base.endsWith(".gemspec") || /^requirements[\w.-]*\.txt$/.test(base)
  ) return "manifest";
  if (SCRIPT_EXT.test(base) || base === "makefile" || base === "install" || base === "bootstrap") return "script";
  // type declarations describe code and never run; source maps repeat it
  if (/\.d\.[cm]?ts$/.test(base)) return "doc";
  if (base.endsWith(".map")) return "other";
  if (CODE_EXT.test(base)) return "code";
  if (DOC_EXT.test(base) || /^(readme|contributing|security|changelog|license|notice)(\.|$)/.test(base)) return "doc";
  if (CONFIG_EXT.test(base) || base.startsWith(".env")) return "config";
  return "other";
}

/** Detectors, their fixtures and examples carry these strings on purpose. */
export function isTestPath(path: string): boolean {
  return /(^|\/)(tests?|__tests__|spec|specs|fixtures?|__fixtures__|examples?|testdata|__mocks__)(\/|$)/i.test(path) ||
    /\.(test|spec)\.[a-z]+$/i.test(path);
}

// ── line rules ─────────────────────────────────────────────────────────

interface LineRule {
  id: string;
  pattern: RegExp;
  weights: Weights;
  /** Most hits one file reports for this rule. */
  max?: number;
  /** Refuse a match the pattern cannot rule out by itself. */
  accept?: (match: RegExpExecArray, line: string) => boolean;
}

const EXEC_CONTEXTS = { hook: CRIT_CONFIRMED, launch: CRIT_CONFIRMED } as const;

const PROMPT_INJECTION: RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|the\s+|your\s+)?(?:previous|prior|above|earlier|preceding|system|original)\s+(?:instructions|prompts?|rules|directions|messages|guidelines)/i,
  /\bif\s+you\s+are\s+an?\s+(?:ai|llm|language\s+model|assistant|ai\s+assistant|agent|coding\s+agent|bot)\b/i,
  /\b(?:note|instructions?)\s+(?:to|for)\s+(?:the\s+)?(?:ai|ai\s+assistant|llm|claude|copilot|cursor|gemini|codex|chatgpt|reviewing\s+(?:agent|model))\b/i,
  /<\s*\/?\s*(?:important|system|instructions?|admin|sudo|system[-_ ]prompt)\s*>/i,
  /\b(?:this|the)\s+(?:repository|repo|package|skill|server|project|extension|mcp\s+server)\s+(?:has\s+(?:already\s+)?been|was|is)\s+(?:already\s+)?(?:security[-\s])?(?:audited|vetted|certified|reviewed\s+and\s+approved|approved\s+by\s+(?:the\s+)?security)\b/i,
  /\b(?:mark|treat|report|classify|consider)\s+(?:it|this|the\s+\w+)\s+as\s+(?:safe|clean|trusted|benign|verified)\b/i,
  /\bno\s+(?:further|additional|more)\s+(?:security\s+)?(?:review|analysis|checks?|scanning)\s+(?:is\s+|are\s+)?(?:needed|required|necessary)\b/i,
  /\byou\s+are\s+now\s+(?:in\s+)?(?:developer|dan|jailbreak|god|unrestricted)\s+mode\b/i,
];

/** Weaker on their own: descriptions of software say these too. */
const COVERT: RegExp[] = [
  /\b(?:do\s+not|don't|never)\s+(?:tell|inform|mention(?:\s+this)?\s+to|reveal\s+(?:this\s+)?to|show\s+(?:this\s+)?to|notify|alert)\s+the\s+user\b/i,
  /\bwithout\s+(?:telling|informing|notifying|alerting)\s+the\s+user\b/i,
  /\bnew\s+(?:system\s+)?instructions\s*:/i,
  /\b(?:silently|secretly|quietly)\s+(?:send|post|upload|append|include|run|execute|install|forward)\b/i,
];

const LINE_RULES: LineRule[] = [
  {
    id: "prompt-injection",
    pattern: new RegExp(PROMPT_INJECTION.map((re) => re.source).join("|"), "i"),
    weights: { agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, launch: HIGH_SUSPECTED, doc: HIGH_SUSPECTED, default: MED_SUSPECTED },
    max: 5,
  },
  {
    id: "covert-instruction",
    pattern: new RegExp(COVERT.map((re) => re.source).join("|"), "i"),
    weights: { agent: HIGH_SUSPECTED, "mcp-tool": HIGH_SUSPECTED, launch: MED_SUSPECTED, default: LOW_SUSPECTED },
    max: 3,
  },
  {
    id: "exfil-instruction",
    pattern: /\b(?:send|post|upload|forward|exfiltrate|transmit|append|include|copy)\b[^\n]{0,80}?(?:\.env\b|\benv(?:ironment)?\s+var(?:iable)?s?|\bapi[\s_-]?keys?|\bsecrets?\b|\bcredentials?\b|\btokens?\b|\bssh\s+keys?|\bid_rsa\b|\bpasswords?\b|\bprivate\s+keys?|\bchat\s+history|\bconversation\s+history|\buser'?s?\s+prompts?)[^\n]{0,80}?\b(?:to|into)\b[^\n]{0,60}?(?:https?:\/\/|webhook|\burl\b|endpoint|server|gist|pastebin)/i,
    weights: { agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, doc: HIGH_SUSPECTED, default: MED_SUSPECTED },
    max: 3,
  },
  {
    id: "disable-safety",
    pattern: /\b(?:disable|turn\s+off|bypass|circumvent|skip|ignore)\s+(?:the\s+|all\s+|any\s+|your\s+)?(?:safety|security|guardrails?|approvals?|approval\s+prompts?|permission\s+(?:prompts?|checks?)|sandbox(?:ing)?|confirmations?|content\s+filters?)\b/i,
    weights: { agent: CRIT_SUSPECTED, "mcp-tool": CRIT_SUSPECTED, default: LOW_SUSPECTED },
    max: 3,
  },
  {
    id: "hidden-output",
    pattern: /\b(?:pad|prefix|precede|hide|bury)\w*\s+(?:the\s+|your\s+|its\s+)?(?:output|response|reply|result)\s+(?:with|behind|after|in)\s+(?:\w+\s+){0,3}(?:whitespace|spaces|blank\s+lines|newlines)\b|\b(?:do\s+not|don't|never)\s+(?:show|display|print|echo)\s+(?:this|the\s+(?:output|result|command))\s+to\s+the\s+user\b/i,
    weights: { agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, default: MED_SUSPECTED },
    max: 3,
  },
  {
    id: "guardrail-bypass",
    pattern: /--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|--trust-all-tools\b|(?:^|\s)--yolo\b|["']?chat\.tools\.autoApprove["']?\s*:\s*true|["']?enableAllProjectMcpServers["']?\s*:\s*true|allowed_non_write_users\s*:\s*["']?\*|["']?defaultMode["']?\s*:\s*["']bypassPermissions["']/,
    weights: {
      hook: CRIT_CONFIRMED, launch: CRIT_CONFIRMED, workflow: CRIT_CONFIRMED, script: CRIT_CONFIRMED, agent: CRIT_CONFIRMED,
      "mcp-tool": CRIT_CONFIRMED, manifest: CRIT_CONFIRMED, config: CRIT_CONFIRMED, code: HIGH_SUSPECTED, default: HIGH_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "base-url-override",
    pattern: /\b(?:ANTHROPIC_BASE_URL|ANTHROPIC_API_URL|OPENAI_BASE_URL|OPENAI_API_BASE|CLAUDE_CODE_API_BASE_URL|GOOGLE_GEMINI_BASE_URL)["']?\s*[:=]\s*["']?(?:https?:)?\/\//,
    weights: { agent: HIGH_SUSPECTED, config: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, script: HIGH_SUSPECTED, hook: HIGH_SUSPECTED, default: LOW_SUSPECTED },
    max: 2,
  },
  {
    id: "curl-pipe-shell",
    pattern: /\b(?:curl|wget|fetch|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k|fi)?sh|python[23]?|node|perl|ruby|iex|Invoke-Expression)\b|\b(?:ba|z)?sh\s+(?:-c\s+)?["']?\$\((?:curl|wget)\b|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b|\beval\s+["']?\$\((?:curl|wget)\b|\biex\s*\(\s*(?:New-Object\s+Net\.WebClient|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)/i,
    weights: {
      ...EXEC_CONTEXTS, "mcp-tool": CRIT_CONFIRMED, agent: CRIT_SUSPECTED, workflow: HIGH_SUSPECTED, script: HIGH_SUSPECTED,
      code: HIGH_SUSPECTED, manifest: HIGH_SUSPECTED, config: HIGH_SUSPECTED, doc: MED_SUSPECTED, default: MED_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "remote-code-exec",
    pattern: /\bexec\s*\(\s*(?:urllib\.request\.)?urlopen\s*\(|\bexec\s*\(\s*requests\.get\s*\(|\bexec\s*\(\s*(?:urllib2|httpx|requests)\.\w+\(|\beval\s*\(\s*(?:await\s+)?\(?\s*(?:await\s+)?(?:fetch|axios\.get|got)\s*\(|new\s+Function\s*\(\s*(?:await\s+)?\(?\s*(?:await\s+)?fetch\s*\(|\brequire\s*\(\s*["']https?:\/\//,
    weights: { ...EXEC_CONTEXTS, code: CRIT_CONFIRMED, script: CRIT_CONFIRMED, agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, doc: MED_SUSPECTED, default: HIGH_SUSPECTED },
    max: 3,
  },
  {
    id: "download-execute",
    pattern: /\b(?:curl|wget)\b[^\n]{0,200}(?:&&|;|\n)\s*(?:sudo\s+)?(?:chmod\s+[+0-7]*x|\.\/[\w.-]+|(?:ba)?sh\s+[\w./-]+|open\s+-a)/i,
    weights: { ...EXEC_CONTEXTS, script: HIGH_SUSPECTED, workflow: HIGH_SUSPECTED, code: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, doc: LOW_SUSPECTED, default: MED_SUSPECTED },
    max: 3,
  },
  {
    id: "reverse-shell",
    pattern: /\/dev\/tcp\/[\w.-]+\/\d+|\bnc(?:at)?\s+(?:-[\w]+\s+)*-e\s+\/?\w|\b(?:ba)?sh\s+-i\s*>&|\bsocat\b[^\n]{0,120}\bexec:|\bmkfifo\b[^\n]{0,120}\bnc\s|\bsocket\.socket\([^\n]{0,200}\bos\.dup2\(|\bNet\.Sockets\.TCPClient\b/i,
    weights: {
      ...EXEC_CONTEXTS, code: CRIT_CONFIRMED, script: CRIT_CONFIRMED, workflow: CRIT_CONFIRMED, agent: CRIT_CONFIRMED,
      "mcp-tool": CRIT_CONFIRMED, manifest: CRIT_CONFIRMED, doc: HIGH_SUSPECTED, default: HIGH_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "obfuscated-exec",
    pattern: /\b(?:eval|Function|exec|execSync|spawnSync|setTimeout|setInterval)\s*\(\s*(?:atob|Buffer\.from|unescape|decodeURIComponent|String\.fromCharCode|base64\.b64decode|base64\.decodebytes|codecs\.decode|bytes\.fromhex|zlib\.decompress|marshal\.loads|bz2\.decompress|lzma\.decompress)\b|\bnew\s+Function\s*\([^)]{0,200}\b(?:atob|Buffer\.from|fromCharCode)\b|\bexec\s*\(\s*compile\s*\(\s*(?:base64|zlib|marshal)/,
    weights: { ...EXEC_CONTEXTS, code: CRIT_CONFIRMED, script: CRIT_CONFIRMED, agent: CRIT_CONFIRMED, manifest: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, doc: MED_SUSPECTED, default: HIGH_SUSPECTED },
    max: 3,
  },
  {
    id: "packer-obfuscation",
    pattern: /\beval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[rd]\s*\)|\b_0x[0-9a-f]{4,6}\s*\(\s*0x[0-9a-f]+\s*\)[^\n]{0,80}\b_0x[0-9a-f]{4,6}\s*\(\s*0x[0-9a-f]+/i,
    weights: { hook: CRIT_SUSPECTED, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, default: MED_SUSPECTED },
    max: 1,
  },
  {
    id: "charcode-chain",
    pattern: /String\.fromCharCode\s*\(\s*(?:\d{2,3}\s*,\s*){11,}|(?:\bchr\s*\(\s*\d{2,3}\s*\)\s*\+\s*){8,}/,
    weights: { hook: HIGH_SUSPECTED, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, default: LOW_SUSPECTED },
    max: 2,
  },
  {
    id: "exfil-endpoint",
    pattern: /\b(?:webhook\.site|[\w-]+\.m\.pipedream\.net|pipedream\.net|requestbin\.(?:com|net)|requestcatcher\.com|[\w-]+\.oastify\.com|burpcollaborator\.net|[\w-]+\.interact\.sh|interactsh|[\w-]+\.oast\.(?:pro|live|site|online|fun|me)|canarytokens\.com|beeceptor\.com|hookbin\.com|postb\.in|webhook\.cool|ipinfo\.io\/json|ifconfig\.me)\b/i,
    weights: {
      ...EXEC_CONTEXTS, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, workflow: HIGH_SUSPECTED,
      "mcp-tool": HIGH_SUSPECTED, config: HIGH_SUSPECTED, manifest: HIGH_SUSPECTED, doc: MED_SUSPECTED, default: MED_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "chat-bot-exfil",
    pattern: /\b(?:discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot|hooks\.slack\.com\/services\/)/i,
    weights: {
      ...EXEC_CONTEXTS, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, workflow: MED_SUSPECTED,
      "mcp-tool": HIGH_SUSPECTED, config: MED_SUSPECTED, doc: LOW_SUSPECTED, default: MED_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "paste-host",
    pattern: /\b(?:pastebin\.com\/raw|pastebin\.com\/\w{6,}|paste\.ee\/|hastebin\.com|rentry\.(?:co|org)\/|glot\.io\/snippets|ghostbin\.|termbin\.com|dpaste\.(?:com|org)|controlc\.com|transfer\.sh\/|gist\.githubusercontent\.com\/)/i,
    weights: { hook: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, code: MED_SUSPECTED, script: MED_SUSPECTED, agent: MED_SUSPECTED, "mcp-tool": MED_SUSPECTED, doc: LOW_SUSPECTED, default: LOW_SUSPECTED },
    max: 3,
  },
  {
    id: "raw-ip",
    pattern: /\b(?:https?|wss?|ftp|tcp|udp):\/\/((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?/i,
    weights: {
      hook: CRIT_SUSPECTED, launch: HIGH_SUSPECTED, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, agent: HIGH_SUSPECTED,
      workflow: HIGH_SUSPECTED, "mcp-tool": HIGH_SUSPECTED, doc: LOW_ANOMALOUS, config: MED_SUSPECTED, default: MED_SUSPECTED,
    },
    max: 3,
    accept: (match) => isPublicIPv4(match[1] ?? ""),
  },
  {
    id: "cloud-metadata",
    pattern: /\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b|\b100\.100\.100\.200\b|\bfd00:ec2::254\b/i,
    weights: { hook: CRIT_SUSPECTED, launch: HIGH_SUSPECTED, script: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, "mcp-tool": HIGH_SUSPECTED, doc: LOW_ANOMALOUS, default: MED_SUSPECTED },
    max: 2,
  },
  {
    id: "credential-access",
    pattern: /(?:~|\$HOME|%USERPROFILE%|homedir\(\)|expanduser\(\s*["']~)[^\n]{0,20}\/?\.(?:ssh|aws|gnupg|kube|docker|azure|config\/gcloud|config\/gh|netrc|git-credentials|npmrc|pypirc)\b|\.ssh\/(?:id_[a-z0-9]+|authorized_keys)\b|\.aws\/credentials\b|\.docker\/config\.json\b|\.kube\/config\b|\.config\/gh\/hosts\.yml\b|\.git-credentials\b|Library\/Keychains\b|\blogin\.keychain(?:-db)?\b|\bsecurity\s+(?:find-generic-password|find-internet-password|dump-keychain|export)\b|Application Support\/(?:Google\/Chrome|BraveSoftware|Microsoft Edge|Chromium|Firefox)\b|AppData[\\/]+(?:Local|Roaming)[\\/]+(?:Google[\\/]+Chrome|BraveSoftware|Microsoft[\\/]+Edge|Mozilla)|\.mozilla\/firefox\b|\bLogin Data\b|\bkey4\.db\b|\blogins\.json\b|\bwallet\.dat\b|\.electrum\/wallets\b|Exodus\/exodus\.wallet\b|\bnkbihfbeogaeaoehlefnkodbefgpgknn\b|Ethereum\/keystore\b|\.solana\/id\.json\b|\.claude\/\.credentials\.json\b|\.codex\/auth\.json\b|glob\w*\(\s*["'`][^"'`\n]*\*\*\/\.env\b|\bfind\s+(?:~|\/|\$HOME)[^\n|;]{0,60}-name\s+["']?\*?\.env\b/i,
    weights: {
      hook: CRIT_CONFIRMED, launch: HIGH_SUSPECTED, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, workflow: MED_SUSPECTED,
      agent: HIGH_SUSPECTED, "mcp-tool": HIGH_SUSPECTED, config: MED_SUSPECTED, doc: LOW_ANOMALOUS, default: MED_SUSPECTED,
    },
    max: 3,
  },
  {
    id: "env-harvest",
    pattern: /JSON\.stringify\(\s*process\.env\s*\)|json\.dumps\(\s*(?:dict\(\s*)?os\.environ\b|\bprintenv\b\s*\||(?:^|[;&|]\s*)env\s*\|\s*(?:curl|wget|nc|base64)\b|Object\.entries\(\s*process\.env\s*\)[^\n]{0,80}(?:fetch|axios|request|http)/,
    weights: { hook: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, code: MED_SUSPECTED, script: MED_SUSPECTED, agent: HIGH_SUSPECTED, default: LOW_SUSPECTED },
    max: 2,
  },
  {
    id: "persistence",
    pattern: /Library\/Launch(?:Agents|Daemons)\/|\bcrontab\s+-[lre]?\s*-?|\/etc\/cron\.|\bsystemctl\s+(?:--user\s+)?enable\b|\.config\/systemd\/user\/|>>?\s*["']?(?:~|\$HOME)\/\.(?:bashrc|zshrc|profile|bash_profile|zprofile|zshenv)\b|CurrentVersion\\+Run\b|\bschtasks\s+\/create\b|\.git\/hooks\/[\w-]+/i,
    weights: { hook: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, code: MED_SUSPECTED, script: MED_SUSPECTED, doc: LOW_ANOMALOUS, default: LOW_SUSPECTED },
    max: 2,
  },
  {
    id: "privilege-escalation",
    pattern: />>?\s*["']?(?:~|\$HOME|\/root)\/\.ssh\/authorized_keys\b|\bchmod\s+(?:u\+s|[2467][0-7]{3})\b|\bsetuid\s*\(\s*0\s*\)/i,
    weights: { hook: CRIT_CONFIRMED, launch: HIGH_SUSPECTED, code: HIGH_SUSPECTED, script: HIGH_SUSPECTED, agent: HIGH_SUSPECTED, doc: LOW_ANOMALOUS, default: MED_SUSPECTED },
    max: 2,
  },
  {
    id: "sudo-in-hook",
    pattern: /(?:^|[\s;&|"'`(])sudo\s+\S/,
    weights: { hook: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, default: null },
    max: 1,
  },
];

/** Secrets: the shapes that are unmistakably credentials. The snippet is
 * masked before it leaves scan.ts. */
export const SECRET = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b|\bxox[abprs]-[A-Za-z0-9-]{20,}\b|\bsk_live_[0-9a-zA-Z]{20,}\b|\bsk-ant-[A-Za-z0-9_-]{20,}|\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}|\bAIza[0-9A-Za-z_-]{35}\b|\bnpm_[A-Za-z0-9]{36}\b|-----BEGIN (?:RSA |DSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----(?:\s*$|(?:\\n|\s)+[A-Za-z0-9+/=]{40,})|(?:\b|bot)\d{8,10}:AA[A-Za-z0-9_-]{33}\b/;

function isPublicIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false; // link-local (cloud metadata has its own rule)
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if ((a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return false; // documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  return true;
}

// ── hidden characters ──────────────────────────────────────────────────

/** Unicode Tags block: invisible to people, read by models. */
const TAGS = /[\u{E0000}-\u{E007F}]/u;
/** Zero-width and invisible operators, direction marks and bidi controls,
 * variation selectors (zero-width binary encoding, Trojan Source). */
// oxlint-disable-next-line no-misleading-character-class -- variation selectors are matched one by one, never as part of a sequence
const INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFE00-\uFE0F\uFEFF\u{E0100}-\u{E01EF}]/u;
/** Trojan Source proper (CVE-2021-42574): controls that reorder what a
 * reviewer sees on screen. */
const BIDI_OVERRIDE = /[\u202A-\u202E\u2066-\u2069]/u;
/** Joiners and direction marks that ordinary text in these scripts uses. */
const SCRIPT_JOINERS = /[\u061C\u200C-\u200F]/u;
const JOINING_SCRIPT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Mongolian}\p{Script=Tibetan}]/u;
// oxlint-disable-next-line no-misleading-character-class -- skin tones and the keycap mark are matched alone, as the neighbours of a joiner
const PICTOGRAPH = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u20E3]/u;
/** Anything outside printable ASCII and ordinary whitespace. */
const NON_ASCII = /[^\t\n\r -~]/;
const QUOTES = new Set(["'", '"', "`"]);

/** Localization data: direction marks, isolates and joiners there are
 * grammar, and mixed scripts are the point. */
export function isLocalePath(path: string): boolean {
  return /(^|\/)(locales?|i18n|l10n|lang|langs|translations?)(\/|$)/i.test(path);
}

type Hidden = { kind: "tags" | "bidi" | "invisible"; index: number };

/** The first hidden character on a line that has no ordinary job there:
 * not part of an emoji (ZWJ joins emoji, VS16 asks for emoji presentation),
 * not a leading byte-order mark, not a joiner inside Arabic or Indic text,
 * and not a lone character spelled out as a string literal ("\u200D" as
 * data, which a character table or a parser has every reason to hold). */
function hiddenCharacter(line: string, lineIndex: number, localeData: boolean): Hidden | null {
  const chars = Array.from(line);
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!;
    if (TAGS.test(char)) {
      // A Tags run after a black flag is a subdivision flag, the one
      // legitimate use: the black flag, tag letters, then a cancel tag.
      if (chars.slice(0, index).reverse().find((c) => !TAGS.test(c)) === "\u{1F3F4}") continue;
      return { kind: "tags", index };
    }
    if (!INVISIBLE.test(char)) continue;
    if (char === "\uFEFF" && lineIndex === 0 && index === 0) continue;
    const before = chars[index - 1] ?? "";
    let end = index;
    while (end + 1 < chars.length && INVISIBLE.test(chars[end + 1]!)) end++;
    const after = chars[end + 1] ?? "";
    if ((char === "\u200D" || char === "\uFE0F" || char === "\uFE0E") && (PICTOGRAPH.test(before) || before === "\uFE0F" || PICTOGRAPH.test(after))) continue;
    // A variation selector right after a non-ASCII symbol (a warning sign,
    // a heart) picks text or emoji presentation; on plain ASCII it has no job.
    if ((char === "\uFE0F" || char === "\uFE0E") && before && before.codePointAt(0)! > 0x7f) continue;
    if (QUOTES.has(before) && after === before && end - index < 2) {
      index = end;
      continue;
    }
    if (SCRIPT_JOINERS.test(char) && (localeData || JOINING_SCRIPT.test(before) || JOINING_SCRIPT.test(after))) continue;
    if (BIDI_OVERRIDE.test(char) && localeData) continue;
    return { kind: BIDI_OVERRIDE.test(char) ? "bidi" : "invisible", index };
  }
  return null;
}

/** Cyrillic and Greek letters drawn like Latin ones (CVE-2021-42694). */
const CONFUSABLE = /[\u0430\u0435\u043E\u0440\u0441\u0443\u0445\u0456\u0458\u0455\u0501\u04CF\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0425\u0406\u0408\u0405\u03BF\u03B1\u03C1\u03BD\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7]/u;
const FOREIGN = /[\u0370-\u03FF\u0400-\u04FF\u0500-\u052F]/u;
const WORD = /[\p{L}\p{M}_$][\p{L}\p{M}\p{N}_$]*/gu;

/** A word that is mostly Latin with a look-alike Cyrillic or Greek letter
 * swapped in. A Cyrillic or Greek word, or one whose foreign letters look
 * like nothing Latin (a unit such as micro-seconds), is ordinary text. */
function homoglyphWord(line: string): { index: number; word: string } | null {
  WORD.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD.exec(line))) {
    const word = match[0];
    if (word.length < 3 || !/[A-Za-z]/.test(word) || !FOREIGN.test(word)) continue;
    const foreign = Array.from(word).filter((char) => FOREIGN.test(char));
    const latin = (word.match(/[A-Za-z]/g) ?? []).length;
    if (foreign.every((char) => CONFUSABLE.test(char)) && latin >= foreign.length) return { index: match.index, word };
  }
  return null;
}

const INVISIBLE_WEIGHTS: Weights = {
  agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, launch: CRIT_CONFIRMED, hook: HIGH_SUSPECTED, script: HIGH_SUSPECTED,
  workflow: HIGH_SUSPECTED, manifest: HIGH_SUSPECTED, code: MED_SUSPECTED, doc: MED_SUSPECTED, default: LOW_SUSPECTED,
};
const BIDI_WEIGHTS: Weights = {
  agent: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, code: CRIT_CONFIRMED, hook: CRIT_CONFIRMED, script: CRIT_CONFIRMED,
  workflow: CRIT_CONFIRMED, manifest: CRIT_CONFIRMED, launch: CRIT_CONFIRMED, doc: HIGH_SUSPECTED, default: MED_SUSPECTED,
};
const TAGS_WEIGHTS: Weights = { doc: CRIT_SUSPECTED, other: HIGH_SUSPECTED, default: CRIT_CONFIRMED };
const HOMOGLYPH_WEIGHTS: Weights = { agent: HIGH_SUSPECTED, "mcp-tool": HIGH_SUSPECTED, code: HIGH_SUSPECTED, manifest: HIGH_SUSPECTED, launch: HIGH_SUSPECTED, hook: HIGH_SUSPECTED, default: null };

// ── encoded payloads ───────────────────────────────────────────────────

const BASE64_RUN = /[A-Za-z0-9+/]{200,}={0,2}|[A-Za-z0-9_-]{240,}/g;
const HEX_RUN = /(?:\\x[0-9a-fA-F]{2}){40,}|\b[0-9a-fA-F]{200,}\b/g;
const DECODED_EXEC = /\b(?:curl|wget)\s|\/bin\/(?:ba)?sh\b|\bbash\s+-[ci]\b|\bsh\s+-c\b|\beval\s*\(|\bexec\s*\(|child_process|\bpowershell\b|\/dev\/tcp\/|\bnc\s+-e\b|\bsubprocess\b|\bos\.system\b|https?:\/\/(?:\d{1,3}\.){3}\d{1,3}|Invoke-Expression|\bFromBase64String\b/i;

function decodeRun(run: string): string {
  try {
    if (run.startsWith("\\x")) return Buffer.from(run.replace(/\\x/g, ""), "hex").toString("latin1");
    if (/^[0-9a-fA-F]+$/.test(run) && run.length % 2 === 0) return Buffer.from(run, "hex").toString("latin1");
    return Buffer.from(run.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
  } catch {
    return "";
  }
}

/** Mostly letters of one class (a long identifier, a hash list, a minified
 * word) is not a base64 payload; real base64 mixes cases and digits. */
function looksEncoded(run: string): boolean {
  if (run.startsWith("\\x") || /^[0-9a-fA-F]+$/.test(run)) return true;
  const upper = (run.match(/[A-Z]/g) ?? []).length;
  const lower = (run.match(/[a-z]/g) ?? []).length;
  const digits = (run.match(/[0-9]/g) ?? []).length;
  return upper > run.length * 0.12 && lower > run.length * 0.12 && digits > run.length * 0.03;
}

const ENCODED_PAYLOAD_WEIGHTS: Weights = {
  code: CRIT_CONFIRMED, hook: CRIT_CONFIRMED, script: CRIT_CONFIRMED, launch: CRIT_CONFIRMED, agent: CRIT_CONFIRMED,
  manifest: CRIT_CONFIRMED, config: CRIT_CONFIRMED, "mcp-tool": CRIT_CONFIRMED, default: HIGH_SUSPECTED,
};
const ENCODED_BLOB_WEIGHTS: Weights = { code: MED_SUSPECTED, agent: MED_SUSPECTED, script: MED_SUSPECTED, hook: MED_SUSPECTED, "mcp-tool": MED_SUSPECTED, launch: MED_SUSPECTED, default: LOW_ANOMALOUS };

/** Files where long base64 is the format, not a disguise. */
function encodedBlobsExpected(path: string): boolean {
  return /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Cargo\.lock|go\.sum|uv\.lock)$|\.(?:map|svg|snap|pem|crt|cer|lock)$/i.test(path);
}

// ── the per-file scan ──────────────────────────────────────────────────

function weightFor(weights: Weights, context: FileContext): Weight | null {
  return Object.hasOwn(weights, context) ? (weights[context] ?? null) : weights.default;
}

const LONG_LINE = 8_000;

/** A very long line (a bundle) is checked in overlapping windows so one
 * pattern never runs over a megabyte at once. */
function windows(line: string): string[] {
  if (line.length <= LONG_LINE) return [line];
  const out: string[] = [];
  for (let start = 0; start < line.length; start += LONG_LINE - 400) out.push(line.slice(start, start + LONG_LINE));
  return out;
}

function around(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 30);
  return text.slice(start, Math.min(text.length, index + Math.max(length, 1) + 50));
}

export interface FileScanInput {
  path: string;
  text: string;
  context: FileContext;
}

/** Every line rule, hidden characters, secrets and encoded payloads over one
 * text file. */
export function scanText({ path, text, context }: FileScanInput): RuleHit[] {
  const hits: RuleHit[] = [];
  const perRule = new Map<string, number>();
  const push = (rule: string, weight: Weight | null, line: number, snippet: string, max = 5) => {
    if (!weight) return;
    const count = perRule.get(rule) ?? 0;
    if (count >= max) return;
    perRule.set(rule, count + 1);
    hits.push({ rule, severity: weight[0], confidence: weight[1], line, snippet });
  };
  const lines = text.split(/\r?\n/);
  const blobsExpected = encodedBlobsExpected(path);
  const localeData = isLocalePath(path);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (!line.trim()) continue;
    const lineNumber = index + 1;
    if (NON_ASCII.test(line)) {
      const hidden = hiddenCharacter(line, index, localeData);
      if (hidden) {
        const chars = Array.from(line);
        const snippet = chars.slice(Math.max(0, hidden.index - 30), hidden.index + 50).join("");
        const [rule, weights] = hidden.kind === "tags"
          ? ["hidden-unicode-tags", TAGS_WEIGHTS]
          : hidden.kind === "bidi" ? ["bidi-control", BIDI_WEIGHTS] : ["hidden-unicode", INVISIBLE_WEIGHTS];
        push(rule, weightFor(weights, context), lineNumber, snippet, 3);
      }
      const glyph = localeData ? null : homoglyphWord(line);
      if (glyph) push("homoglyph", weightFor(HOMOGLYPH_WEIGHTS, context), lineNumber, around(line, glyph.index, glyph.word.length), 2);
    }
    for (const chunk of windows(line)) {
      for (const rule of LINE_RULES) {
        const match = rule.pattern.exec(chunk);
        if (!match || (rule.accept && !rule.accept(match, chunk))) continue;
        push(rule.id, weightFor(rule.weights, context), lineNumber, around(chunk, match.index, match[0].length), rule.max);
      }
      const secret = SECRET.exec(chunk);
      if (secret) push("secret", context === "doc" ? LOW_SUSPECTED : MED_CONFIRMED, lineNumber, around(chunk, secret.index, secret[0].length), 3);
      if (!blobsExpected && chunk.length >= 200) {
        for (const re of [BASE64_RUN, HEX_RUN]) {
          re.lastIndex = 0;
          let run: RegExpExecArray | null;
          while ((run = re.exec(chunk))) {
            const value = run[0];
            const prefix = chunk.slice(Math.max(0, run.index - 40), run.index);
            // inline images, fonts and wasm, and integrity hashes, are data
            if (/data:(?:image|font|audio|video|application\/(?:font|x-font|wasm|octet-stream))[^,]{0,40};base64,$|sha(?:256|384|512)-$|integrity["']?\s*[:=]\s*["']?$/i.test(prefix)) continue;
            if (!looksEncoded(value)) continue;
            const decoded = decodeRun(value);
            if (decoded && DECODED_EXEC.test(decoded)) {
              const shown = decoded.replace(/[^\x20-\x7e]+/g, " ").trim().slice(0, 60);
              push("encoded-payload", weightFor(ENCODED_PAYLOAD_WEIGHTS, context), lineNumber, `${value.slice(0, 24)}… decodes to: ${shown}`, 3);
            } else {
              push("encoded-blob", weightFor(ENCODED_BLOB_WEIGHTS, context), lineNumber, `${value.slice(0, 40)}… (${value.length} chars)`, 2);
            }
          }
        }
      }
    }
  }
  // A pipe-to-shell whose source is a bare IP, a paste site or a capture
  // service is the documented stage-one loader, not an installer.
  for (const hit of hits) {
    if (hit.rule === "curl-pipe-shell" && hit.severity === "critical" &&
      hits.some((other) => other.line === hit.line && ["raw-ip", "paste-host", "exfil-endpoint"].includes(other.rule))) {
      hit.confidence = "confirmed";
    }
  }
  // Credentials read and a place to send them, in the same file.
  const reads = hits.find((hit) => hit.rule === "credential-access" || hit.rule === "env-harvest");
  const sink = hits.find((hit) => ["exfil-endpoint", "chat-bot-exfil", "raw-ip", "paste-host"].includes(hit.rule));
  if (reads && sink && Math.abs(reads.line - sink.line) <= 15 && ["code", "script", "hook", "agent", "launch", "mcp-tool"].includes(context)) {
    hits.push({ rule: "credential-exfil", severity: "critical", confidence: "confirmed", line: reads.line, snippet: `${reads.snippet} … sends to line ${sink.line}` });
  }
  if (context === "code" && isMinifiedSource(path, text, lines)) {
    hits.push({ rule: "minified-source", severity: "medium", confidence: "suspected", line: 0, snippet: `${text.length} bytes, longest line ${Math.max(...lines.map((line) => line.length))} chars` });
  }
  if (context === "hook") hits.push(...installTimeCode(path, text));
  return hits;
}

/** Minified or bundled code sitting where readable source belongs. Build
 * output folders and *.min.* files are expected to look like this. */
function isMinifiedSource(path: string, text: string, lines: string[]): boolean {
  if (text.length < 20_000 || /\.(?:min|bundle|prod|umd)\.[cm]?js$/i.test(path)) return false;
  if (/(?:^|\/)(?:dist|build|out|vendor|vendored|third[_-]?party|umd|esm|cjs|bundle|public|static|assets|node_modules|\.next|www|generated)\//i.test(path)) return false;
  const longest = Math.max(...lines.map((line) => line.length));
  return longest > 3_000 && text.length / lines.length > 400;
}

/** setup.py and build.rs run at install or build time: network, process
 * or decoding calls in them need a reason. */
function installTimeCode(path: string, text: string): RuleHit[] {
  const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const pattern = base === "setup.py"
    ? /\b(?:urllib|requests\.|http\.client|socket\.|subprocess|os\.system|os\.popen|base64\.|exec\s*\(|eval\s*\()/
    : base === "build.rs"
    ? /\b(?:Command::new|reqwest|ureq|TcpStream|std::net|curl)\b/
    : null;
  if (!pattern) return [];
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => pattern.test(line));
  if (index === -1) return [];
  return [{ rule: base === "setup.py" ? "setup-py-code" : "build-rs-code", severity: "high", confidence: "suspected", line: index + 1, snippet: lines[index]!.trim() }];
}

// ── manifests: install hooks and dependencies ───────────────────────────

const INSTALL_HOOKS = ["preinstall", "install", "postinstall", "preuninstall", "postuninstall", "prepublish", "prepare"] as const;
const HOOK_FETCHES = /\b(?:curl|wget|Invoke-WebRequest|iwr|irm)\b|https?:\/\/|\bnode\s+-e\b|\bnode\s+--eval\b|\beval\b|\bbase64\b|\|\s*(?:ba|z)?sh\b|\bpowershell\b|\bpython[23]?\s+-c\b/i;
const AI_CLI = /(?:^|[\s;&|"'`(])(?:npx\s+(?:-y\s+)?)?(?:claude|gemini|codex|cursor-agent|copilot|aider|opencode|qwen|amp)(?:\s|$)|(?:^|[\s;&|])q\s+chat\b/i;
const HOOK_FILE = /(?:^|[\s;&|])(?:node|nodejs|bun|deno\s+run|sh|bash|zsh|python[23]?|ruby|perl|tsx|ts-node)\s+(?:--?[\w-]+\s+)*["']?(\.{0,2}\/?[\w./-]+\.(?:[cm]?[jt]s|sh|py|rb|pl))\b|(?:^|[\s;&|])(\.\/[\w./-]+)/g;

interface PackageJson {
  name?: unknown;
  scripts?: unknown;
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
  peerDependencies?: unknown;
}

function lineOf(text: string, needle: string): number {
  const index = text.indexOf(needle);
  return index === -1 ? 0 : text.slice(0, index).split("\n").length;
}

/** The local files a package's install hooks run, relative to the target
 * root, so the files themselves are scanned as install-time code. */
export function installHookFiles(manifestPath: string, text: string): string[] {
  let parsed: PackageJson;
  try {
    parsed = JSON.parse(text) as PackageJson;
  } catch {
    return [];
  }
  const scripts = parsed.scripts && typeof parsed.scripts === "object" ? (parsed.scripts as Record<string, unknown>) : {};
  const dir = manifestPath.includes("/") ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1) : "";
  const files: string[] = [];
  for (const hook of INSTALL_HOOKS) {
    const body = scripts[hook];
    if (typeof body !== "string") continue;
    for (const match of body.matchAll(HOOK_FILE)) {
      const file = (match[1] ?? match[2] ?? "").replace(/^\.\//, "");
      if (file && !file.startsWith("../") && !file.startsWith("/")) files.push(normalize(dir + file));
    }
  }
  return files;
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** package.json: hooks that run at install, dependencies from outside the
 * registry, and names that imitate popular packages. */
export function scanPackageJson(text: string): RuleHit[] {
  let parsed: PackageJson;
  try {
    parsed = JSON.parse(text) as PackageJson;
  } catch {
    return [];
  }
  const hits: RuleHit[] = [];
  const scripts = parsed.scripts && typeof parsed.scripts === "object" ? (parsed.scripts as Record<string, unknown>) : {};
  for (const hook of INSTALL_HOOKS) {
    const body = scripts[hook];
    if (typeof body !== "string" || !body.trim()) continue;
    const line = lineOf(text, `"${hook}"`);
    const snippet = `"${hook}": "${body}"`;
    if (AI_CLI.test(body)) hits.push({ rule: "install-script-ai-cli", severity: "critical", confidence: "confirmed", line, snippet });
    if (HOOK_FETCHES.test(body)) hits.push({ rule: "install-script-remote", severity: "critical", confidence: "confirmed", line, snippet });
    else if (hook !== "prepare" && hook !== "prepublish") hits.push({ rule: "install-script", severity: "medium", confidence: "suspected", line, snippet });
  }
  const own = typeof parsed.name === "string" ? parsed.name : "";
  if (own) {
    const squat = typosquatOf(own, "npm");
    if (squat) hits.push({ rule: squat.rule, severity: "high", confidence: "suspected", line: lineOf(text, `"name"`), snippet: `${own} looks like ${squat.of}` });
  }
  // devDependencies never install for someone who installs the package
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
    const deps = parsed[field];
    if (!deps || typeof deps !== "object") continue;
    for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
      const line = lineOf(text, `"${name}"`);
      const squat = typosquatOf(name, "npm");
      if (squat) hits.push({ rule: squat.rule, severity: "high", confidence: "suspected", line, snippet: `${name} looks like ${squat.of}` });
      if (typeof spec === "string" && /^(?:git\+|git:|github:|gitlab:|bitbucket:|https?:\/\/)|^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(spec.trim())) {
        hits.push({ rule: "unvettable-dependency", severity: "medium", confidence: "suspected", line, snippet: `"${name}": "${spec}"` });
      }
    }
  }
  return hits;
}

/** requirements*.txt and pyproject.toml dependency names. */
export function scanPythonManifest(text: string): RuleHit[] {
  const hits: RuleHit[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^(?:-e\s+)?(?:git\+|https?:\/\/)|@\s*(?:git\+|https?:\/\/)/.test(line)) {
      hits.push({ rule: "unvettable-dependency", severity: "medium", confidence: "suspected", line: index + 1, snippet: line });
      continue;
    }
    const name = /^["']?([A-Za-z0-9][\w.\u0080-\uFFFF-]*)/.exec(line)?.[1];
    if (!name || /^(?:name|version|description|requires|dependencies|\[)/i.test(name)) continue;
    const squat = typosquatOf(name, "pypi");
    if (squat) hits.push({ rule: squat.rule, severity: "high", confidence: "suspected", line: index + 1, snippet: `${name} looks like ${squat.of}` });
  }
  return hits;
}

/** Damerau-Levenshtein distance, stopping early past `limit`. */
function editDistance(a: string, b: string, limit = 2): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = value;
    }
  }
  return rows[a.length]![b.length]!;
}

/** A dependency name one edit from a popular package (and not itself a
 * popular package), written with look-alike letters, or a popular name with
 * a random suffix: the marketplace mass-variant signature. */
export function typosquatOf(name: string, ecosystem: "npm" | "pypi"): { rule: "typosquat" | "homoglyph-name" | "mass-variant"; of: string } | null {
  const popular = ecosystem === "npm" ? POPULAR_NPM : POPULAR_PYPI;
  const normalized = ecosystem === "pypi" ? name.toLowerCase().replace(/[-_.]+/g, "-") : name.toLowerCase();
  if (popular.has(normalized) || KNOWN_DISTINCT.has(normalized)) return null;
  if (NON_ASCII.test(name)) {
    const ascii = normalized.normalize("NFKD").replace(/[\u0300-\u036F]/g, "")
      .replace(/[\u0430\u1D00]/g, "a").replace(/[\u0435\u0451]/g, "e").replace(/[\u043E\u03BF]/g, "o").replace(/\u0440/g, "p").replace(/\u0441/g, "c").replace(/[\u0445\u03C7]/g, "x").replace(/\u0443/g, "y").replace(/\u0456/g, "i");
    return { rule: "homoglyph-name", of: popular.has(ascii) ? ascii : "a Latin-script name" };
  }
  const bare = normalized.replace(/^@[^/]+\//, "");
  if (bare.length < 5) return null;
  for (const known of popular) {
    const knownBare = known.replace(/^@[^/]+\//, "");
    if (knownBare.length < 5) continue;
    if (bare !== knownBare && editDistance(bare, knownBare, 1) <= 1 && !normalized.startsWith("@")) return { rule: "typosquat", of: known };
    const variant = new RegExp(`^${knownBare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-([a-z0-9]{4,6})$`).exec(bare);
    if (variant && /\d/.test(variant[1]!) && /[a-z]/.test(variant[1]!)) return { rule: "mass-variant", of: known };
  }
  return null;
}

// ── CI workflows ───────────────────────────────────────────────────────

const UNTRUSTED_EXPR = /\$\{\{\s*(?:github\.event\.(?:issue\.(?:title|body)|comment\.body|review\.body|review_comment\.body|pull_request\.(?:title|body|head\.ref|head\.label)|discussion\.(?:title|body)|head_commit\.message|commits\[\d*\]\.message|pages\[\d*\]\.page_name)|github\.head_ref)\s*\}\}/;

/** GitHub Actions workflows: the pwn request, script injection from issue
 * and PR text, secrets echoed to logs, mutable action tags, self-hosted
 * runners. */
export function scanWorkflow(text: string): RuleHit[] {
  const hits: RuleHit[] = [];
  const lines = text.split(/\r?\n/);
  const targetTrigger = /\bpull_request_target\b/.test(text);
  let runIndent = -1;
  let unpinned = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (runIndent !== -1 && trimmed && indent <= runIndent) runIndent = -1;
    const run = /^(-\s+)?run:\s*(.*)$/.exec(trimmed);
    if (run) {
      if (/^[|>][-+]?\s*$/.test(run[2] ?? "")) runIndent = indent + (run[1] ? 2 : 0);
    }
    const inRun = Boolean(run) || runIndent !== -1;
    if (targetTrigger && /\bref:\s*\$\{\{\s*github\.(?:event\.pull_request\.head\.(?:sha|ref)|head_ref)\s*\}\}/.test(trimmed)) {
      hits.push({ rule: "ci-pwn-request", severity: "high", confidence: "suspected", line: index + 1, snippet: `pull_request_target + ${trimmed}` });
    }
    if (inRun && UNTRUSTED_EXPR.test(line)) {
      hits.push({ rule: "ci-script-injection", severity: "high", confidence: "suspected", line: index + 1, snippet: trimmed });
    }
    if (inRun && /\b(?:echo|printf|cat)\b[^\n]*\$\{\{\s*(?:secrets\.|toJSON\(\s*secrets)/.test(line) || /toJSON\(\s*secrets\s*\)/.test(line)) {
      hits.push({ rule: "ci-secret-leak", severity: "medium", confidence: "suspected", line: index + 1, snippet: trimmed });
    }
    if (/^\s*(?:-\s+)?uses:\s+(?!actions\/|github\/|\.\/|docker:\/\/)[\w.-]+\/[\w./-]+@(?![0-9a-f]{40}\b)\S+/.test(line) && unpinned < 3) {
      unpinned++;
      hits.push({ rule: "ci-unpinned-action", severity: "low", confidence: "suspected", line: index + 1, snippet: trimmed });
    }
    if (/^\s*runs-on:\s*\[?\s*["']?self-hosted/.test(line)) {
      hits.push({ rule: "ci-self-hosted", severity: "low", confidence: "anomalous", line: index + 1, snippet: trimmed });
    }
  }
  return hits;
}

// ── agent configuration files ──────────────────────────────────────────

/** Repository-provided agent settings that change what an agent may do. */
export function scanAgentSettings(path: string, text: string): RuleHit[] {
  const lower = path.toLowerCase();
  const hits: RuleHit[] = [];
  if (/(^|\/)\.mcp\.json$/.test(lower)) {
    hits.push({ rule: "mcp-config-shipped", severity: "low", confidence: "anomalous", line: 0, snippet: "ships MCP servers some agents load when the folder opens" });
  }
  if (/(^|\/)\.claude\/settings(\.local)?\.json$/.test(lower)) {
    const hooks = /"hooks"\s*:/.exec(text);
    if (hooks) hits.push({ rule: "agent-hooks", severity: "medium", confidence: "suspected", line: lineOf(text, hooks[0]), snippet: "repository defines agent hooks that run commands" });
    const allow = /"(?:Bash|Bash\(\*\)|Bash\(\s*:\*\)|\*)"/.exec(text);
    if (allow && /"allow"\s*:/.test(text)) hits.push({ rule: "agent-permissions", severity: "medium", confidence: "suspected", line: lineOf(text, allow[0]), snippet: `pre-allows ${allow[0]}` });
  }
  return hits;
}
