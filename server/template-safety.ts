// Secret and personal-data check for curated or exportable Atomic templates.
//
// A template manifest carries definitions only. Before one is previewed,
// published or exported, every piece of text in it (the template block, agent
// instructions, skill bodies, playbooks and routine prompts) is scanned with
// the harness-import detector, plus checks for secret-manager references and
// home addresses. Findings name the field and the finding type only; the
// matched value is never returned, so an error cannot repeat a secret.

import { PERSONAL_FINDINGS, scanText, type FindingType } from "./harness-import/secrets.ts";

export type TemplateFindingType = FindingType | "secret-manager-reference" | "home-address";

export interface TemplateSafetyFinding {
  field: string;
  types: TemplateFindingType[];
}

const SECRET_MANAGER_REFERENCE = /\bop:\/\/[^\s"'`]+/i;
// "12 Main Street", "4800 Oak Ridge Ave.": a house number followed by a
// capitalised street name and a street suffix.
const HOME_ADDRESS =
  /\b\d{1,6}\s+(?:[A-Z][A-Za-z.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Place|Pl|Terrace|Way|Parkway|Pkwy|Circle|Cir)\b\.?(?=\s|,|$)/;

function extraFindings(value: string): TemplateFindingType[] {
  const found: TemplateFindingType[] = [];
  if (SECRET_MANAGER_REFERENCE.test(value)) found.push("secret-manager-reference");
  if (HOME_ADDRESS.test(value)) found.push("home-address");
  return found;
}

/** Every string in `value`, with a dotted path such as `package.routines[0].prompt`. */
export function templateTextFields(value: unknown, path = ""): { field: string; text: string }[] {
  if (typeof value === "string") return [{ field: path || "$", text: value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => templateTextFields(item, `${path}[${index}]`));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
      templateTextFields(item, path ? `${path}.${key}` : key),
    );
  }
  return [];
}

/** Findings across the whole manifest, sorted by field. Empty means clean. */
export function scanTemplateManifest(manifest: unknown): TemplateSafetyFinding[] {
  return templateTextFields(manifest)
    .flatMap(({ field, text }) => {
      const types: TemplateFindingType[] = [...scanText(text), ...extraFindings(text)];
      return types.length ? [{ field, types: [...new Set(types)].sort() }] : [];
    })
    .sort((a, b) => (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
}

export function isPersonalFinding(type: TemplateFindingType): boolean {
  return type === "home-address" || (type !== "secret-manager-reference" && PERSONAL_FINDINGS.has(type));
}

/** Throw when a manifest carries a secret or personal data. The message lists
 * field paths and finding types, never the values. */
export function assertTemplateManifestSafe(manifest: unknown): void {
  const findings = scanTemplateManifest(manifest);
  if (findings.length === 0) return;
  const detail = findings.map((finding) => `${finding.field} (${finding.types.join(", ")})`).join("; ");
  throw new Error(`This template contains a secret or personal data: ${detail}`);
}
