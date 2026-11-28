// What a new PAW starts from. Two built-in templates:
//
//   empty     any organization: the folders, a short README in each, and a
//             manifest with no owner (nothing is locked until an
//             Administrator sets one).
//   chibitek  Chibitek installs (the setup wizard's "Do you work at
//             Chibitek?"): Chibitek's departments, owners and load rules,
//             plus the brand rules, which are not confidential. The rest of
//             Chibitek's organization layer is synced in (server/paw/sync.ts)
//             and is never bundled in the app, because the app also ships to
//             people outside Chibitek.
//
// An organization can also point Atomic at its own template with the MDM
// key PawTemplate (a built-in name, or an https URL to a template JSON file:
// { "paw.yaml": "...", "files": { "org/company.md": "..." } }).
import { CHIBITEK_DEPARTMENTS } from "../../shared/paw.ts";
import { defaultManifest, normalizeManifest, parseManifest, safeRelative, type PawManifest } from "./manifest.ts";

export interface PawTemplate {
  name: string;
  manifest: PawManifest;
  /** Relative path to text, for org/ and departments/ only. */
  files: Record<string, string>;
}

export const BUILTIN_TEMPLATES = ["empty", "chibitek"] as const;
export type BuiltinTemplate = typeof BUILTIN_TEMPLATES[number];

const ERICK = "erick.grau@example.invalid";
const REVIEWED = "2026-10-02";

export { CHIBITEK_DEPARTMENTS };

const CHIBITEK_BRAND_RULES = `# Chibitek brand rules

These rules apply to everything written for or about Chibitek. They are company policy: no
department or person can override them.

- Spell it **Chibitek**. Never ChibiTek, Chibi Tek or CHIBITEK in running text.
- Chibitek is the company. Chibitek Labs is its product and innovation arm, not a separate company.
- Say **Administrator**, not Admin.
- No emojis and no em dashes in emails, reports, proposals or any formal document.
- Plain language first ("No Geek-Speak"): say what a thing does for the reader.
- The slogan: "We make IT effortless so you can create, disrupt, and grow." Use it exactly as written.
- Naming story: Mochii and Chibitek are named after Erick's dogs, Mochii and Chibi (both Japanese
  words). Tell the dog story rather than "rice cake".
- "Mochii" always stays in Latin letters, in every language.
`;

const README = (title: string, body: string) => `# ${title}\n\n${body}\n`;

function emptyFiles(): Record<string, string> {
  // Shape matches skills/build-paw/paw-skeleton so the interview has a place
  // for every answer. Placeholders stay until the person fills them.
  return {
    "org/company.md": "# Company\n\n- Name: Your Organization\n- What we do: (fill in)\n- Mission: (fill in)\n- Hard rules agents must follow: (fill in; no secrets)\n",
    "org/glossary.md": README("Glossary", "Company and product terms. (fill in)"),
    "org/tools.md": README("Tools", "Approved apps, engines and connectors assistants may talk about. (fill in)"),
    "org/policies/ai-use.md": "# AI use policy\n\n- Humans own decisions that affect customers or money.\n- Agents propose; owners approve irreversible actions.\n- No pasting secrets into prompts or PAW files.\n",
    "org/policies/engineering.md": "# Engineering policy\n\n- Tests before merge for behavior changes.\n- No force-push to shared main without explicit owner OK.\n- Dependencies stay pinned; review new ones before adding.\n",
    "org/policies/secrets.md": "# Secrets policy\n\n- Passwords and API keys live in a password manager, never in PAW, git, or chat.\n- If an agent finds a secret in a file, it stops, redacts, and alerts the owner.\n- Rotate anything that may have leaked.\n",
    "org/brand/voice.md": README("Voice", "How writing should sound. (fill in)"),
    "org/brand/README.md": README("Brand", "Logos, colors, fonts, voice and tone."),
    "org/marketing/positioning.md": README("Positioning", "Who you serve and why you are different. (fill in)"),
    "org/marketing/README.md": README("Marketing", "Positioning, approved claims, campaigns."),
    "org/clients/README.md": README("Clients", "Client profiles, scoped by role. Never patient data."),
    "me/about-me.md": "# About me\n\n- **Name:** (fill in)\n- **Role:** (fill in)\n\n## Goals\n\n(fill in)\n\n## How I like to work\n\n(fill in)\n",
    "me/CHANGELOG.md": "# PAW changelog\n\nDated notes of what changed in this workspace. Newest first.\n\n## (no updates yet)\n\nFilled by the build-paw interview and later lasting-fact saves.\n",
    "CLAUDE.md": "# Claude rules for this PAW\n\n- If PAW is unfilled, run the build-paw interview first. When I share new lasting facts, offer to save them to the right PAW file.\n- Read `paw.yaml` first. Load only the files the matching job lists.\n- Policies under `org/policies/` always win. Never override them without an explicit yes for that file.\n- Never read or write secrets. Point to a password manager instead.\n- Prefer editing `me/` for personal notes. Propose changes to `org/` and `departments/` and save after a quick yes.\n- Keep `me/personal/` private. Append accepted updates to `me/CHANGELOG.md`.\n- Keep answers short. Cite the PAW file you used.\n",
    "AGENTS.md": "# Agent rules for this PAW\n\n- If PAW is unfilled, run the build-paw interview first. When I share new lasting facts, offer to save them to the right PAW file.\n- Layer order: organization, then department, then person.\n- Closer layers win only where `paw.yaml` lists them under `overridable`.\n- `me/personal/` is private. Company-scoped agents must not open it.\n- Stop loading files when the token budget is spent. List remaining paths instead.\n- No credentials, tokens, or customer PII in any PAW file.\n- Log accepted updates in `me/CHANGELOG.md` with the date.\n",
    "CONTEXT.md": README("Context", "Signpost for which PAW files to load for a job. Prefer paw.yaml load rules."),
  };
}

export function emptyTemplate(organization = ""): PawTemplate {
  return { name: "empty", manifest: defaultManifest(organization, "empty"), files: emptyFiles() };
}

export function chibitekTemplate(): PawTemplate {
  const manifest = normalizeManifest({
    version: 1,
    organization: { name: "Chibitek", template: "chibitek" },
    owners: { org: ERICK, departments: Object.fromEntries(CHIBITEK_DEPARTMENTS.map((department) => [department.id, ERICK])) },
    departments: CHIBITEK_DEPARTMENTS,
    policies: ["org/policies/**", "org/brand/brand-rules.md"],
    overridable: ["voice.md"],
    budget: { tokens: 6_000 },
    load: [
      { job: "default", files: ["org/company.md", "org/policies/**", "org/brand/brand-rules.md", "departments/{department}/CONTEXT.md", "me/about-me.md"] },
      { job: "sales-email", match: ["sales email", "prospect", "outreach", "follow-up email", "cold email"], files: ["org/brand/**", "departments/sales-and-marketing/voice.md", "departments/sales-and-marketing/templates/**"] },
      { job: "proposal", match: ["proposal", "quote", "statement of work", "sow"], files: ["org/brand/**", "org/marketing/**", "departments/sales-and-marketing/templates/**"] },
      { job: "content", match: ["blog", "post", "newsletter", "social", "video", "script"], files: ["org/brand/**", "departments/creative/**"] },
      { job: "code", match: ["code", "repo", "pull request", "bug", "deploy", "build"], files: ["org/tools.md", "departments/development/CONTEXT.md"] },
    ],
    files: { "org/brand/brand-rules.md": { owner: ERICK, reviewed: REVIEWED } },
    sync: { source: "local", localSource: "~/workspace/PAW-seed/chibitek", history: { repo: "chibitek/paw-chibitek" } },
  });
  const files: Record<string, string> = {
    ...emptyFiles(),
    "org/company.md": README("Chibitek", "Chibitek's full organization layer syncs in from Nexus (or, until that is on, from the folder set in Settings > General > PAW). Until then, the brand rules in org/brand/brand-rules.md apply."),
    "org/brand/brand-rules.md": CHIBITEK_BRAND_RULES,
  };
  for (const department of CHIBITEK_DEPARTMENTS) {
    files[`departments/${department.id}/CONTEXT.md`] = README(department.name, "How this team works: its SOPs, skills and templates. Synced from the organization; the owner keeps it current.");
  }
  return { name: "chibitek", manifest, files };
}

export function builtinTemplate(name: string, organization = ""): PawTemplate | null {
  if (name === "chibitek") return chibitekTemplate();
  if (name === "empty") return emptyTemplate(organization);
  return null;
}

const MAX_TEMPLATE_BYTES = 2_000_000;

/** A template fetched from an organization's URL (MDM PawTemplate). Only
 * org/ and departments/ files are accepted; anything else is dropped. */
export function parseTemplateJson(name: string, source: string): PawTemplate | null {
  if (source.length > MAX_TEMPLATE_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const manifestSource = typeof value["paw.yaml"] === "string" ? value["paw.yaml"] : "";
  const files: Record<string, string> = {};
  const listed = value.files && typeof value.files === "object" && !Array.isArray(value.files) ? value.files as Record<string, unknown> : {};
  for (const [path, body] of Object.entries(listed)) {
    if (typeof body !== "string" || !safeRelative(path) || /[*{}]/.test(path)) continue;
    if (!(path.startsWith("org/") || path.startsWith("departments/"))) continue;
    files[path] = body;
  }
  return { name, manifest: manifestSource ? parseManifestText(manifestSource, name) : defaultManifest("", name), files };
}


function parseManifestText(source: string, name: string): PawManifest {
  const manifest = parseManifest(source);
  return { ...manifest, organization: { ...manifest.organization, template: name } };
}

/** The template a new PAW uses: the organization's MDM PawTemplate when set,
 * else Chibitek's for Chibitek staff, else the empty one. */
export function chooseTemplateName(input: { mdmTemplate?: string | null; chibitek?: boolean }): string {
  if (input.mdmTemplate) return input.mdmTemplate;
  return input.chibitek ? "chibitek" : "empty";
}
