// Validators for the Spec to Ship documents: spec, plan, review and the
// GO/NO-GO ship record. Each checks that the required sections exist and are
// filled in, plus the few rules a section must keep (Boundaries has Always,
// Ask first and Never; every plan task has acceptance criteria and a
// verification step; a GO record has a rollback plan and no open Critical).
//
// Templates live in docs/chibitek/spec-to-ship/. With `template: true`, a
// document may still hold its `<fill in: ...>` placeholders and an open
// decision, which is how CI checks the templates themselves.
import { parseSections, sectionKey, substance, type Section } from "./sections.ts";

export type DocumentKind = "spec" | "plan" | "review" | "ship";

export const DOCUMENT_KINDS: readonly DocumentKind[] = ["spec", "plan", "review", "ship"];

/** The blank templates, relative to the repo root. CI checks them with
 * `pnpm spec:check --templates`. */
export const TEMPLATE_DIR = "docs/chibitek/spec-to-ship";
export const TEMPLATES: Readonly<Record<DocumentKind, string>> = {
  spec: "spec.md",
  plan: "plan.md",
  review: "review.md",
  ship: "go-no-go.md",
};

export interface Problem {
  message: string;
  section?: string;
  line?: number;
}

export interface Validation {
  kind: DocumentKind;
  ok: boolean;
  problems: Problem[];
}

export interface ValidateOptions {
  /** Allow placeholders and an undecided verdict (for blank templates). */
  template?: boolean;
}

type SectionCheck = (section: Section, all: Section[], options: ValidateOptions) => string[];

interface Requirement {
  title: string;
  aliases?: readonly string[];
  check?: SectionCheck;
}

const labelPattern = (label: string): RegExp =>
  new RegExp(String.raw`(?:^|\n)\s*(?:#{1,6}\s+|[-*+]\s+)?(?:\*\*|__)?${label.replace(/ /g, "\\s+")}(?:\*\*|__)?\s*(?::|\n|$)`, "i");

const checkboxes = (body: string): { checked: boolean; text: string }[] =>
  [...body.matchAll(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/gm)].map((match) => ({ checked: match[1] !== " ", text: match[2].trim() }));

export interface ReviewFinding {
  severity: string;
  text: string;
  resolved: boolean;
}

const SEVERITY_LINE = /^\s*[-*+]\s+(?:\*\*|__)?\[?(Critical|Required|Nit|Optional|FYI)\]?(?:\*\*|__)?\s*[:.-]?\s*(.*)$/i;

/** Labelled findings in a section body. Struck through (~~...~~) or marked
 * "(resolved)" counts as resolved. */
export function reviewFindings(body: string): ReviewFinding[] {
  const found: ReviewFinding[] = [];
  for (const line of body.split("\n")) {
    const match = SEVERITY_LINE.exec(line.replace(/^(\s*[-*+]\s+)~~/, "$1"));
    if (!match) continue;
    const severity = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
    const label = severity === "Fyi" ? "FYI" : severity;
    found.push({ severity: label, text: match[2].trim(), resolved: /~~/.test(line) || /\(resolved\)/i.test(line) });
  }
  return found;
}

const openBlocking = (findings: ReviewFinding[], severities: readonly string[]) =>
  findings.filter((finding) => !finding.resolved && severities.includes(finding.severity));

/** The decision word in a body: GO, NO-GO, or null when it is not exactly one. */
export function decisionOf(body: string): "GO" | "NO-GO" | null {
  const text = body.replace(/<!--[\s\S]*?-->/g, " ").replace(/<fill in[^>]*>/gi, " ");
  const noGo = (text.match(/\bNO-GO\b/g) ?? []).length;
  const go = (text.replace(/\bNO-GO\b/g, " ").match(/\bGO\b/g) ?? []).length;
  if (noGo && !go) return "NO-GO";
  if (go && !noGo) return "GO";
  return null;
}

const UNDO = /\b(?:revert|roll(?:ing)?\s*back|rollback|disable|feature flag|flag off|redeploy|restore|downgrade|previous (?:release|version|build))\b/i;
const EMPTY_PLAN = /^(?:n\/?a|none|no|nothing|tbd|todo|later|not needed|not applicable)\.?$/i;

const boundaries: SectionCheck = (section) =>
  ["Always", "Ask first", "Never"].filter((label) => !labelPattern(label).test(section.body)).map((label) => `Boundaries is missing "${label}"`);

const LABEL_LINE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?[A-Za-z][A-Za-z ]{1,30}(?:\*\*|__)?\s*:/;

/** The text that follows `Label:`, on its line and the lines after it, up
 * to the next labelled line. Null when the label is absent. */
function labelledBlock(body: string, labels: readonly string[]): string | null {
  const lines = body.split("\n");
  for (const label of labels) {
    const start = new RegExp(String.raw`^\s*(?:[-*+]\s+)?(?:\*\*|__)?${label.replace(/ /g, "\\s+")}(?:\*\*|__)?\s*:(?:\*\*|__)?(.*)$`, "i");
    const index = lines.findIndex((line) => start.test(line));
    if (index < 0) continue;
    const rest: string[] = [start.exec(lines[index])?.[1] ?? ""];
    for (const line of lines.slice(index + 1)) {
      if (LABEL_LINE.test(line)) break;
      rest.push(line);
    }
    return rest.join("\n");
  }
  return null;
}

const tasks: SectionCheck = (section, all, options) => {
  const end = all.find((later) => later.line > section.line && later.level <= section.level)?.line ?? Number.POSITIVE_INFINITY;
  const inside = all.filter((child) => child.level === section.level + 1 && child.line > section.line && child.line < end);
  if (!inside.length) return ["Tasks needs at least one task as a subheading (### Task 1: ...)"];
  const problems: string[] = [];
  for (const task of inside) {
    for (const [name, labels] of [["acceptance criteria", ["Acceptance criteria", "Acceptance"]], ["verification step", ["Verify", "Verification"]]] as const) {
      const value = labelledBlock(task.body, labels);
      if (value === null) problems.push(`task "${task.title}" is missing its ${name} (${labels[0]}: ...)`);
      else if (!substance(value, { allowPlaceholders: options.template })) problems.push(`task "${task.title}" has its ${name} left empty`);
    }
  }
  return problems;
};

const verdict: SectionCheck = (section, all, options) => {
  if (options.template) return [];
  const text = section.body.toUpperCase();
  const approve = /\bAPPROVE\b/.test(text);
  const changes = /\bREQUEST CHANGES\b/.test(text);
  if (approve === changes) return ["Verdict must say exactly one of APPROVE or REQUEST CHANGES"];
  const findings = all.find((other) => other.key === "findings");
  const blocking = openBlocking(reviewFindings(findings?.body ?? ""), ["Critical", "Required"]);
  return approve && blocking.length ? [`Verdict is APPROVE with ${blocking.length} open Critical or Required finding(s)`] : [];
};

const rollback: SectionCheck = (section, _all, options) => {
  const problems: string[] = [];
  for (const label of ["Trigger", "Steps"]) {
    if (!labelPattern(label).test(section.body)) problems.push(`Rollback plan is missing "${label}:"`);
  }
  if (options.template) return problems;
  const text = substance(section.body);
  const plain = text.replace(/\b(?:trigger|steps|owner)\b/gi, " ").replace(/\s+/g, " ").trim();
  if (!plain || EMPTY_PLAN.test(plain)) problems.push("Rollback plan is empty; a GO/NO-GO record always needs one");
  else if (!UNDO.test(text)) problems.push("Rollback plan does not say how to undo the change (revert, roll back, disable a flag, redeploy or restore)");
  return problems;
};

const checklist: SectionCheck = (section, all, options) => {
  const boxes = checkboxes(section.body);
  if (!boxes.length) return [`${section.title} needs checkbox items (- [ ] ...)`];
  if (options.template) return [];
  const decision = decisionOf(all.find((other) => other.key === "decision")?.body ?? "");
  const open = boxes.filter((box) => !box.checked);
  return decision === "GO" && open.length ? [`GO with ${open.length} unticked checklist item(s): ${open.map((box) => box.text).join("; ")}`] : [];
};

const firstHour: SectionCheck = (section) => (checkboxes(section.body).length ? [] : ["First-hour checks needs checkbox items (- [ ] ...)"]);

const decision: SectionCheck = (section, all, options) => {
  if (options.template) return [];
  const value = decisionOf(section.body);
  if (!value) return ["Decision must say exactly one of GO or NO-GO"];
  const findings = all.find((other) => other.key === "review findings");
  const critical = openBlocking(reviewFindings(findings?.body ?? ""), ["Critical"]);
  return value === "GO" && critical.length ? [`Decision is GO with ${critical.length} open Critical finding(s); any Critical means NO-GO`] : [];
};

const REQUIREMENTS: Readonly<Record<DocumentKind, readonly Requirement[]>> = {
  spec: [
    { title: "Objective" },
    { title: "Tech stack", aliases: ["Stack"] },
    { title: "Commands" },
    { title: "Project structure", aliases: ["Structure"] },
    { title: "Code style" },
    { title: "Testing strategy", aliases: ["Testing"] },
    { title: "Boundaries", check: boundaries },
    { title: "Success criteria" },
    { title: "Open questions" },
  ],
  plan: [
    { title: "Goal" },
    { title: "Source spec", aliases: ["Spec"] },
    { title: "Dependency graph", aliases: ["Dependencies"] },
    { title: "Tasks", check: tasks },
    { title: "Checkpoints" },
    { title: "Risks" },
  ],
  review: [
    { title: "Summary" },
    { title: "Correctness" },
    { title: "Readability" },
    { title: "Architecture" },
    { title: "Security" },
    { title: "Performance" },
    { title: "Findings" },
    { title: "Verdict", check: verdict },
  ],
  ship: [
    { title: "Change summary", aliases: ["Summary"] },
    { title: "Review findings", aliases: ["Findings"] },
    { title: "Checklist", check: checklist },
    { title: "Rollback plan", check: rollback },
    { title: "First-hour checks", aliases: ["First hour checks"], check: firstHour },
    { title: "Decision", check: decision },
  ],
};

export const requiredSections = (kind: DocumentKind): string[] => REQUIREMENTS[kind].map((requirement) => requirement.title);

export function validateDocument(kind: DocumentKind, markdown: string, options: ValidateOptions = {}): Validation {
  const all = parseSections(markdown);
  const problems: Problem[] = [];
  for (const requirement of REQUIREMENTS[kind]) {
    const keys = [requirement.title, ...(requirement.aliases ?? [])].map(sectionKey);
    const section = all.find((candidate) => keys.includes(candidate.key));
    if (!section) {
      problems.push({ section: requirement.title, message: `missing section "${requirement.title}"` });
      continue;
    }
    if (!substance(section.body, { allowPlaceholders: options.template })) {
      problems.push({ section: requirement.title, line: section.line, message: `section "${requirement.title}" is empty` });
      continue;
    }
    for (const message of requirement.check?.(section, all, options) ?? []) problems.push({ section: requirement.title, line: section.line, message });
  }
  return { kind, ok: problems.length === 0, problems };
}

export const validateSpec = (markdown: string, options?: ValidateOptions) => validateDocument("spec", markdown, options);
export const validatePlan = (markdown: string, options?: ValidateOptions) => validateDocument("plan", markdown, options);
export const validateReview = (markdown: string, options?: ValidateOptions) => validateDocument("review", markdown, options);
export const validateGoNoGo = (markdown: string, options?: ValidateOptions) => validateDocument("ship", markdown, options);

/** The kind a document declares with `<!-- spec-to-ship: plan -->`, else a
 * guess from its file name. */
export function detectKind(markdown: string, path = ""): DocumentKind | null {
  const declared = /<!--\s*spec-to-ship:\s*(spec|plan|review|ship)\s*-->/i.exec(markdown);
  if (declared) return declared[1].toLowerCase() as DocumentKind;
  const name = path.toLowerCase().split(/[\\/]/).pop() ?? "";
  if (/go-?no-?go|ship/.test(name)) return "ship";
  if (/review/.test(name)) return "review";
  if (/plan/.test(name)) return "plan";
  if (/spec/.test(name)) return "spec";
  return null;
}
