// Secret and personal-data scanner for everything a harness import could
// write. It reports finding TYPES only: callers never receive the matched
// value, so a report built from findings cannot leak what it found.
//
// High recall on purpose. A false positive holds one item back for a person
// to review; a false negative writes a credential into a review folder.
import { createHash } from "node:crypto";

export type FindingType =
  | "supabase-token"
  | "github-token"
  | "slack-token"
  | "slack-webhook"
  | "anthropic-key"
  | "openai-style-key"
  | "aws-access-key"
  | "google-api-key"
  | "google-oauth-token"
  | "bearer-token"
  | "jwt"
  | "private-key"
  | "resend-key"
  | "1password-service-token"
  | "secret-assignment"
  | "email"
  | "phone";

interface Pattern {
  type: FindingType;
  regex: RegExp;
  /** Extra check on the match; the value never leaves this module. */
  accept?: (match: RegExpExecArray) => boolean;
}

const EXAMPLE_EMAIL_DOMAINS = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid)$/i;
const hasLetterAndDigit = (value: string) => /[A-Za-z]/.test(value) && /\d/.test(value);

const PATTERNS: Pattern[] = [
  { type: "private-key", regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { type: "supabase-token", regex: /\bsbp_[A-Za-z0-9]{20,}/g },
  { type: "supabase-token", regex: /\bsb_secret_[A-Za-z0-9_-]{16,}/g },
  { type: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9]{30,}/g },
  { type: "github-token", regex: /\bgithub_pat_[A-Za-z0-9_]{22,}/g },
  { type: "slack-token", regex: /\bxox[abprse]-[A-Za-z0-9-]{10,}/g },
  { type: "slack-webhook", regex: /(?:https?:\/\/)?hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{8,}/gi },
  { type: "anthropic-key", regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  {
    type: "openai-style-key",
    regex: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g,
    accept: (m) => hasLetterAndDigit(m[0]),
  },
  { type: "aws-access-key", regex: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { type: "google-api-key", regex: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { type: "google-oauth-token", regex: /\bya29\.[0-9A-Za-z_-]{20,}/g },
  {
    type: "bearer-token",
    regex: /\bBearer\s+([A-Za-z0-9._~+/-]{16,}=*)/g,
    accept: (m) => hasLetterAndDigit(m[1]!),
  },
  { type: "jwt", regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    type: "resend-key",
    regex: /\bre_[A-Za-z0-9_]{20,}/g,
    accept: (m) => hasLetterAndDigit(m[0].slice(3)),
  },
  { type: "1password-service-token", regex: /\bops_[A-Za-z0-9_-]{30,}/g },
  {
    type: "secret-assignment",
    // NAME=value or NAME: value, where NAME carries a credential word. The
    // value must look like material, not a placeholder, variable or command.
    regex: /\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL)S?[A-Za-z0-9_]*)\s*[:=]\s*["'`]?([^\s"'`,;)]+)/gi,
    accept: (m) => {
      const name = m[1]!;
      const value = m[2]!;
      // The credential word must stand as its own segment (API_KEY, xai-token),
      // not inside another word (monkey), and a bare `key:` is a YAML id field.
      if (/^keys?$/i.test(name)) return false;
      const segment = /(?:^|[_.-])(?:api[_-]?)?(?:key|token|secret|password|passwd|pwd|credentials?)s?(?:$|[_.-])/i.test(name);
      const camel = /[a-z0-9](?:Key|Token|Secret|Password|Credentials?)s?$/.test(name);
      if (!segment && !camel) return false;
      if (value.length < 12) return false;
      if (/^[<${%[(*]/.test(value) || /^(?:process\.env|env\.|os\.environ|your[-_]|x{4,}|\.{3})/i.test(value)) return false;
      if (/^(?:true|false|null|undefined|none|required|optional|string|number)$/i.test(value)) return false;
      return hasLetterAndDigit(value);
    },
  },
  {
    type: "email",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g,
    accept: (m) => !EXAMPLE_EMAIL_DOMAINS.test(m[0]),
  },
  // North American numbers: (555) 123-4567, 555-123-4567, +1 555 123 4567.
  { type: "phone", regex: /(?<![\w-])(?:\+?1[\s.-]?)?\(?[2-9]\d{2}\)?[\s.-]\d{3}[\s.-]\d{4}(?![\w-])/g },
  // International: +44 20 7946 0958, +91-98765-43210.
  { type: "phone", regex: /(?<![\w+])\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,5}){2,4}(?!\w)/g },
];

/** Finding types present in `text`, deduplicated and sorted. */
export function scanText(text: string): FindingType[] {
  const found = new Set<FindingType>();
  for (const pattern of PATTERNS) {
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text))) {
      if (!pattern.accept || pattern.accept(match)) {
        found.add(pattern.type);
        break;
      }
    }
  }
  return [...found].sort();
}

export interface FieldFindings {
  field: string;
  types: FindingType[];
}

/** Scan several named fields of one item. Returns only fields with findings. */
export function scanFields(fields: Record<string, string | undefined>): FieldFindings[] {
  return Object.entries(fields).flatMap(([field, value]) => {
    if (!value) return [];
    const types = scanText(value);
    return types.length ? [{ field, types }] : [];
  });
}

// ── secret references ──────────────────────────────────────────────────
// The in-app import does not hold an item back over a credential: it swaps
// the value for an environment variable reference (`${GITHUB_TOKEN}`) that
// the person fills in later. The value is replaced inside this module and
// never returned; callers learn only the finding type and the variable name.

/** Personal details are reported, not replaced: they are not credentials. */
export const PERSONAL_FINDINGS: ReadonlySet<FindingType> = new Set<FindingType>(["email", "phone"]);
export const isSecretFinding = (type: FindingType): boolean => !PERSONAL_FINDINGS.has(type);

type TokenFinding = Exclude<FindingType, "email" | "phone" | "secret-assignment">;

const ENV_BASE: Record<TokenFinding, string> = {
  "supabase-token": "SUPABASE_TOKEN",
  "github-token": "GITHUB_TOKEN",
  "slack-token": "SLACK_TOKEN",
  "slack-webhook": "SLACK_WEBHOOK_URL",
  "anthropic-key": "ANTHROPIC_API_KEY",
  "openai-style-key": "OPENAI_API_KEY",
  "aws-access-key": "AWS_ACCESS_KEY_ID",
  "google-api-key": "GOOGLE_API_KEY",
  "google-oauth-token": "GOOGLE_OAUTH_TOKEN",
  "bearer-token": "API_BEARER_TOKEN",
  jwt: "JWT_TOKEN",
  "private-key": "PRIVATE_KEY",
  "resend-key": "RESEND_API_KEY",
  "1password-service-token": "OP_SERVICE_ACCOUNT_TOKEN",
};

/** A fixed hint per type for a masked preview. Never built from the value. */
const MASK_HINT: Record<Exclude<FindingType, "secret-assignment">, string> = {
  "supabase-token": "sb",
  "github-token": "gh",
  "slack-token": "xox",
  "slack-webhook": "hooks.slack.com/",
  "anthropic-key": "sk-ant-",
  "openai-style-key": "sk-",
  "aws-access-key": "AKIA",
  "google-api-key": "AIza",
  "google-oauth-token": "ya29.",
  "bearer-token": "Bearer ",
  jwt: "eyJ",
  "private-key": "-----BEGIN PRIVATE KEY-----",
  "resend-key": "re_",
  "1password-service-token": "ops_",
  email: "",
  phone: "",
};

/** A masked label for a finding. Only the type (and, for a NAME=value
 * assignment, the variable name) shapes it; the matched value never does. */
export function maskedHint(type: FindingType, envVar?: string): string {
  if (type === "secret-assignment") return `${envVar ?? "SECRET"}=••••••••`;
  return `${MASK_HINT[type]}••••••••`;
}

export interface SecretReference {
  type: FindingType;
  envVar: string;
}

export interface SecretReferencer {
  /** Replace every credential in `text` with `${ENV_NAME}`; personal details
   * stay. One value maps to one name for the referencer's lifetime, so the
   * same token used by two bots becomes the same variable. `remaining` lists
   * secret types still present afterwards: a caller must hold that text back. */
  redact(text: string): { text: string; refs: SecretReference[]; remaining: FindingType[] };
  /** `${NAME}` for one value known to be a credential (an MCP server's env
   * value), named after `base` and shared with every other use of the value. */
  reference(value: string, base: string): { text: string; ref: SecretReference };
}

const PRIVATE_KEY_BLOCK =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g;

function envNameFromAssignment(name: string): string {
  const clean = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (/^[A-Z]/.test(clean) ? clean : `SECRET_${clean}`).slice(0, 64);
}

export function createSecretReferencer(): SecretReferencer {
  // Keyed by a digest so the map never holds a value.
  const nameByDigest = new Map<string, string>();
  const taken = new Set<string>();
  const nameFor = (type: FindingType, value: string, base: string): string => {
    const digest = createHash("sha256").update(`${type}\0${value}`).digest("hex");
    const known = nameByDigest.get(digest);
    if (known) return known;
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
    taken.add(name);
    nameByDigest.set(digest, name);
    return name;
  };

  return {
    reference(value, base) {
      const envVar = nameFor("secret-assignment", value, envNameFromAssignment(base) || "SECRET");
      return { text: `\${${envVar}}`, ref: { type: "secret-assignment", envVar } };
    },
    redact(input) {
      const refs: SecretReference[] = [];
      const reference = (type: FindingType, value: string, base: string) => {
        const envVar = nameFor(type, value, base);
        if (!refs.some((ref) => ref.type === type && ref.envVar === envVar)) refs.push({ type, envVar });
        return `\${${envVar}}`;
      };
      // The scan pattern matches only a key's header; replace the whole block.
      let text = input.replace(PRIVATE_KEY_BLOCK, (block) => reference("private-key", block, ENV_BASE["private-key"]));
      for (const pattern of PATTERNS) {
        if (PERSONAL_FINDINGS.has(pattern.type) || pattern.type === "private-key") continue;
        const regex = new RegExp(pattern.regex.source, pattern.regex.flags);
        text = text.replace(regex, (...args: unknown[]) => {
          // (match, ...groups, offset, input): none of the patterns use named groups.
          const parts = args.slice(0, -2).map((value) => (typeof value === "string" ? value : ""));
          const match = Object.assign(parts, { index: 0, input: "" }) as unknown as RegExpExecArray;
          const whole = match[0];
          if (pattern.accept && !pattern.accept(match)) return whole;
          if (pattern.type === "secret-assignment") {
            const value = match[2]!;
            const at = whole.lastIndexOf(value);
            return `${whole.slice(0, at)}${reference(pattern.type, value, envNameFromAssignment(match[1]!))}${whole.slice(at + value.length)}`;
          }
          const base = ENV_BASE[pattern.type as TokenFinding];
          if (pattern.type === "bearer-token") {
            const value = match[1]!;
            const replacement = reference(pattern.type, value, base);
            return whole.replace(value, () => replacement);
          }
          return reference(pattern.type, whole, base);
        });
      }
      return { text, refs, remaining: scanText(text).filter(isSecretFinding) };
    },
  };
}
