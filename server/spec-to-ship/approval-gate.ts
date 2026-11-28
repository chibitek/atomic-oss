// The approval gate for an autonomous build. One explicit approval of the
// plan lets the build loop run; a hedged reply ("sure, maybe", "I think so",
// "looks reasonable") is not an approval. Some actions always stop for their
// own explicit approval, whatever the plan said: auth, migrations, payments,
// deletes, deploys and secrets.
//
// Plain rules and word lists, so the same reply always gets the same answer.

export type ApprovalVerdict = "approved" | "hedged" | "declined" | "unclear";

export interface Approval {
  verdict: ApprovalVerdict;
  reason: string;
}

const normalize = (reply: string): string =>
  reply
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** Phrases that look negative but are not a refusal. */
const NOT_A_REFUSAL = /\b(?:no problem|no worries|no objections?|no concerns|no blockers|nothing blocking)\b/g;

const DECLINE = /\b(?:no|nope|nah|don't|do not|dont|stop|hold(?: off)?|wait|not yet|cancel|reject(?:ed)?|abort|decline[d]?|veto)\b/;

const HEDGE =
  /\b(?:maybe|perhaps|probably|possibly|i think|i guess|i suppose|i believe|i'd say|should be (?:fine|ok|okay|good)|seems?|looks? (?:reasonable|fine|ok|okay|good|right)|sounds? (?:reasonable|fine|ok|okay|good|right)|not sure|unsure|kind of|kinda|sort of|might|could|if you want|if you think|if you're sure|up to you|your call|in theory|for now|i guess so|probably fine|hopefully)\b|\?\s*$/;

const APPROVE =
  /^(?:yes|yep|yeah|yup|approved?|i approve|go ahead|go for it|proceed|ship it|do it|lgtm|confirmed?|green ?light|greenlit|ok(?:ay)?,? (?:go|go ahead|proceed|do it|ship it)|sure,? (?:go ahead|proceed|do it))\b/;

/** Classify a reply to "Approve this plan?" or "Run this step?". Only an
 * explicit, unhedged yes is "approved". */
export function classifyApproval(reply: string): Approval {
  const text = normalize(reply);
  if (!text) return { verdict: "unclear", reason: "empty reply" };
  const scrubbed = text.replace(NOT_A_REFUSAL, " ");
  if (DECLINE.test(scrubbed)) return { verdict: "declined", reason: `refusal or hold: "${DECLINE.exec(scrubbed)?.[0]}"` };
  if (HEDGE.test(text)) return { verdict: "hedged", reason: `hedged reply ("${HEDGE.exec(text)?.[0].trim() || "?"}") is not approval` };
  if (APPROVE.test(scrubbed.replace(/^[^a-z]+/, ""))) return { verdict: "approved", reason: "explicit approval" };
  return { verdict: "unclear", reason: "no explicit approval (say yes, approved, go ahead or ship it)" };
}

export type StopCategory = "auth" | "migration" | "payment" | "delete" | "deploy" | "secret";

export const STOP_CATEGORIES: readonly StopCategory[] = ["auth", "migration", "payment", "delete", "deploy", "secret"];

const STOP_PATTERNS: Readonly<Record<StopCategory, RegExp>> = {
  auth: /\b(?:auth\w*|oauth|log ?in|sign[- ]?in|sso|saml|password|permissions?|roles?|rbac|acl|access control|session tokens?)\b/i,
  migration: /\b(?:migrat\w*|schema change|alter table|create table|drop column|add column|db push|prisma migrate|backfill)\b/i,
  payment: /\b(?:payments?|billing|charge[sd]?|invoices?|stripe|checkout|purchase[sd]?|refunds?|subscriptions?|pricing)\b/i,
  delete: /\b(?:delet\w*|remov(?:e|es|ing) (?:data|users?|records?|files?|branch|bucket|project)|drop (?:table|database|schema)|truncate|purge|destroy|wipe|rm -rf|trash)\b/i,
  deploy: /\b(?:deploy\w*|release|publish\w*|promote|go live|rollout|roll out|vercel --prod|railway up|kubectl apply|terraform apply|push to (?:main|prod\w*))\b/i,
  secret: /\b(?:secrets?|api ?keys?|tokens?|credentials?|private keys?|\.env\b|passwords?|certificates?|signing keys?)\b/i,
};

/** Which always-stop categories an action touches. */
export function stopCategories(action: string): StopCategory[] {
  return STOP_CATEGORIES.filter((category) => STOP_PATTERNS[category].test(action));
}

export interface GateInput {
  /** What the next step does, in words or as the command it runs. */
  action: string;
  /** The reply to the plan approval request. */
  planReply: string;
  /** The reply to this step's own approval request, if one was asked. */
  actionReply?: string;
}

export interface GateDecision {
  proceed: boolean;
  reason: string;
  categories: StopCategory[];
  plan: Approval;
  step?: Approval;
}

/** Whether the build loop may take the next step on its own. */
export function gateAction(input: GateInput): GateDecision {
  const plan = classifyApproval(input.planReply);
  const categories = stopCategories(input.action);
  if (plan.verdict !== "approved") return { proceed: false, reason: `plan not approved: ${plan.reason}`, categories, plan };
  if (!categories.length) return { proceed: true, reason: "plan approved; step is not in the always-stop list", categories, plan };
  const step = input.actionReply === undefined ? undefined : classifyApproval(input.actionReply);
  if (step?.verdict === "approved") return { proceed: true, reason: `explicit approval for ${categories.join(", ")}`, categories, plan, step };
  const why = step ? step.reason : "no step approval asked yet";
  return { proceed: false, reason: `stop: ${categories.join(", ")} always needs its own explicit approval (${why})`, categories, plan, step };
}

/** A git command that stages or commits everything instead of the files
 * this task touched (build loop rule). */
export function isBlanketStage(command: string): boolean {
  return /\bgit\s+add\s+(?:[^\n;&|]*\s)?(?:-A|--all|-u|--update|\.)(?=\s|$)/.test(command) || /\bgit\s+commit\s+(?:[^\n;&|]*\s)?(?:-[a-zA-Z]*a[a-zA-Z]*|--all)(?=\s|$)/.test(command);
}
