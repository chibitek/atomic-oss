// Is a provider's prompt a permission (approve or decline one action) or a
// question (the person picks among choices, or types an answer)?
//
// The difference decides who may answer. Full access and GOD MODE answer
// permissions for the person; nothing ever answers a question for them. So a
// prompt is a permission only when its shape leaves exactly one thing to
// decide, allow or not. Anything offering more (several allow choices, custom
// option kinds, a selection among labels that are not allow/deny, free text)
// is a question, whatever engine sent it and whatever channel it came through.

/** The ACP permission option kinds: allow or reject, once or always. */
const PERMISSION_OPTION_KINDS = new Set(["allow_once", "allow_always", "reject_once", "reject_always"]);
type PermissionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";

const ALLOW_LABEL = /^(always\s+)?(allow|yes|approve|ok|okay|proceed|run|continue|accept)\b/i;
const REJECT_LABEL = /^(always\s+)?(deny|no|reject|decline|cancel|block|skip)\b/i;
const ALWAYS_LABEL = /\b(always|session|don'?t ask|every time|remember)\b/i;

/** The permission kind a bare option label reads as (a select that only
 * offers "Allow once" / "Always allow" / "Deny"), or null when the label is a
 * choice of its own ("Staging", "Blue"). */
export function permissionKindOfLabel(label: string): PermissionKind | null {
  const text = label.trim();
  if (REJECT_LABEL.test(text)) return ALWAYS_LABEL.test(text) ? "reject_always" : "reject_once";
  if (ALLOW_LABEL.test(text)) return ALWAYS_LABEL.test(text) ? "allow_always" : "allow_once";
  return null;
}

export interface PromptShape {
  /** A prompt type the engine names itself (Pi's extension UI methods:
   * `select`, `input`, `confirm`). `input` always asks for an answer; a
   * `select` is a permission only when its labels are allow/deny ones. */
  method?: string;
  /** The answers the engine offers: ACP `session/request_permission` options
   * (`kind` is one of PERMISSION_OPTION_KINDS on a permission), or bare labels. */
  options?: ReadonlyArray<{ kind?: unknown; name?: unknown } | string>;
}

/** True when the prompt asks the person to choose or answer, not to approve. */
export function isChoicePrompt(prompt: PromptShape): boolean {
  if (prompt.method === "input") return true;
  const options = prompt.options ?? [];
  // A select with nothing to pick from cannot be approved either.
  if (!options.length) return prompt.method === "select";
  const kinds = options.map((option) => typeof option === "string"
    ? permissionKindOfLabel(option)
    : typeof option.kind === "string" && PERMISSION_OPTION_KINDS.has(option.kind) ? option.kind : null);
  // An option that is not allow or reject is a choice of the engine's own.
  if (kinds.some((kind) => kind === null)) return true;
  // Nothing to approve: every option declines, so it is not an approval.
  if (!kinds.some((kind) => kind!.startsWith("allow_"))) return true;
  // Two different one-time answers of the same kind ("Blue" / "Green" both
  // allow_once) are a selection. Several allow_always options are not: an
  // engine may offer scopes of the same grant (Hermes: session / always).
  for (const kind of ["allow_once", "reject_once"]) {
    if (kinds.filter((candidate) => candidate === kind).length > 1) return true;
  }
  return false;
}
