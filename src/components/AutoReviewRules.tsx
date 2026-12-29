// Settings > Permissions > Auto-review rules: the person's plain-English
// Allow / Ask / Block rules (shared/permission-settings.ts), matched by code
// at the permission gate (server/permission-gate.ts). Typing the sentence
// prefills the fields beside it (suggestRuleFromText); every field stays
// editable, and what is saved is exactly what the fields show.
import { useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { moveRule, newRuleId } from "@/lib/permissions-api";
import {
  MAX_DESCRIPTION,
  MAX_MATCH,
  MAX_RULES,
  RULE_ACTIONS,
  RULE_DECISIONS,
  suggestRuleFromText,
  type PermissionRule,
  type RuleAction,
  type RuleDecision,
} from "../../shared/permission-settings";
import { Switch } from "./SettingsPrimitives";

const FIELD = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";
const PILL = "inline-flex items-center gap-1.5 rounded-full bg-control px-3.5 py-1.5 text-[13px] font-medium text-ink transition-colors enabled:hover:brightness-110 disabled:opacity-50";
const ICON = "rounded-md p-1.5 text-ink-secondary transition-colors enabled:hover:bg-control enabled:hover:text-ink disabled:opacity-30";

const DECISION_STYLE: Record<RuleDecision, string> = {
  allow: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  ask: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  block: "bg-red-500/15 text-red-600 dark:text-red-400",
};

const decisionLabel = (decision: RuleDecision) => t(("permissions.rules.decision." + decision) as LocaleKey);
const actionLabel = (action: RuleAction) => t(("permissions.rules.action." + action) as LocaleKey);

function RuleEditor({ initial, onSave, onCancel, busy }: {
  initial: PermissionRule;
  onSave: (rule: PermissionRule) => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const [rule, setRule] = useState(initial);
  // Until the person picks a field by hand, the sentence keeps prefilling it.
  const [touched, setTouched] = useState(initial.description !== "");
  const set = (patch: Partial<PermissionRule>) => { setTouched(true); setRule((current) => ({ ...current, ...patch })); };
  const describe = (description: string) =>
    setRule((current) => ({ ...current, description, ...(touched ? {} : suggestRuleFromText(description)) }));
  const valid = rule.description.trim().length > 0;
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-hairline/40 bg-inset/40 p-4"
      onSubmit={(event) => { event.preventDefault(); if (valid) onSave({ ...rule, description: rule.description.trim(), match: rule.match.trim(), app: rule.action === "app" ? rule.app.trim() : "" }); }}
    >
      <label className="flex flex-col gap-1.5 text-[12px] font-medium text-ink-secondary">
        {t("permissions.rules.sentence")}
        <input autoFocus className={FIELD} value={rule.description} maxLength={MAX_DESCRIPTION}
          placeholder={t("permissions.rules.sentencePlaceholder")} onChange={(event) => describe(event.target.value)} />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5 text-[12px] font-medium text-ink-secondary">
          {t("permissions.rules.decisionLabel")}
          <select className={FIELD} value={rule.decision} onChange={(event) => set({ decision: event.target.value as RuleDecision })}>
            {RULE_DECISIONS.map((decision) => <option key={decision} value={decision}>{decisionLabel(decision)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[12px] font-medium text-ink-secondary">
          {t("permissions.rules.actionLabel")}
          <select className={FIELD} value={rule.action} onChange={(event) => set({ action: event.target.value as RuleAction })}>
            {RULE_ACTIONS.map((action) => <option key={action} value={action}>{actionLabel(action)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-[12px] font-medium text-ink-secondary">
          {t("permissions.rules.matchLabel")}
          <input className={FIELD} value={rule.match} maxLength={MAX_MATCH} placeholder={t("permissions.rules.matchPlaceholder")}
            onChange={(event) => set({ match: event.target.value })} />
        </label>
        {rule.action === "app" && (
          <label className="flex flex-col gap-1.5 text-[12px] font-medium text-ink-secondary">
            {t("permissions.rules.appLabel")}
            <input className={FIELD} value={rule.app} maxLength={120} placeholder={t("permissions.rules.appPlaceholder")}
              onChange={(event) => set({ app: event.target.value })} />
          </label>
        )}
      </div>
      {rule.decision === "allow" && <p className="text-[12px] leading-relaxed text-ink-secondary">{t("permissions.rules.allowLimits")}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={PILL} onClick={onCancel} disabled={busy}>{t("permissions.rules.cancel")}</button>
        <button type="submit" className={cn(PILL, "bg-accent text-white")} disabled={busy || !valid}>{t("permissions.rules.save")}</button>
      </div>
    </form>
  );
}

function ruleDetail(rule: PermissionRule): string {
  return [
    actionLabel(rule.action),
    rule.app ? t("permissions.rules.inApp", { app: rule.app }) : "",
    rule.match ? t("permissions.rules.matching", { match: rule.match }) : "",
  ].filter(Boolean).join(" \u00b7 ");
}

export function AutoReviewRules({ rules, busy, onChange }: {
  rules: PermissionRule[];
  busy: boolean;
  onChange: (rules: PermissionRule[]) => void;
}) {
  const [editing, setEditing] = useState<PermissionRule | null>(null);
  const save = (rule: PermissionRule) => {
    const exists = rules.some((candidate) => candidate.id === rule.id);
    onChange(exists ? rules.map((candidate) => (candidate.id === rule.id ? rule : candidate)) : [...rules, rule]);
    setEditing(null);
  };
  const blank = (): PermissionRule => ({ id: newRuleId(), decision: "ask", description: "", action: "any", match: "", app: "", enabled: true });
  return (
    <div className="flex flex-col gap-3">
      {rules.length === 0 && !editing && <p className="text-[13px] leading-relaxed text-ink-secondary">{t("permissions.rules.empty")}</p>}
      {rules.length > 0 && (
        <ul className="flex flex-col">
          {rules.map((rule, index) => editing?.id === rule.id ? (
            <li key={rule.id} className="py-2"><RuleEditor initial={rule} onSave={save} onCancel={() => setEditing(null)} busy={busy} /></li>
          ) : (
            <li key={rule.id} data-rule-id={rule.id} className="flex items-center gap-3 border-t border-hairline/40 py-3 first:border-t-0">
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-semibold", DECISION_STYLE[rule.decision], !rule.enabled && "opacity-50")}>
                {decisionLabel(rule.decision)}
              </span>
              <div className={cn("min-w-0 flex-1", !rule.enabled && "opacity-50")}>
                <div className="truncate text-[14px] text-ink">{rule.description}</div>
                <div className="truncate text-[12px] text-ink-secondary">{ruleDetail(rule)}</div>
              </div>
              <button type="button" className={ICON} aria-label={t("permissions.rules.moveUp")} disabled={busy || index === 0}
                onClick={() => onChange(moveRule(rules, rule.id, -1))}><ArrowUp size={15} /></button>
              <button type="button" className={ICON} aria-label={t("permissions.rules.moveDown")} disabled={busy || index === rules.length - 1}
                onClick={() => onChange(moveRule(rules, rule.id, 1))}><ArrowDown size={15} /></button>
              <button type="button" className={ICON} aria-label={t("permissions.rules.edit")} disabled={busy}
                onClick={() => setEditing(rule)}><Pencil size={15} /></button>
              <button type="button" className={ICON} aria-label={t("permissions.rules.delete")} disabled={busy}
                onClick={() => onChange(rules.filter((candidate) => candidate.id !== rule.id))}><Trash2 size={15} /></button>
              <Switch checked={rule.enabled} aria-label={t("permissions.rules.enabled")} disabled={busy}
                onClick={() => onChange(rules.map((candidate) => (candidate.id === rule.id ? { ...candidate, enabled: !candidate.enabled } : candidate)))} />
            </li>
          ))}
        </ul>
      )}
      {editing && !rules.some((rule) => rule.id === editing.id) && (
        <RuleEditor initial={editing} onSave={save} onCancel={() => setEditing(null)} busy={busy} />
      )}
      {!editing && (
        <div>
          <button type="button" className={PILL} disabled={busy || rules.length >= MAX_RULES} onClick={() => setEditing(blank())}>
            <Plus size={14} /> {t("permissions.rules.add")}
          </button>
        </div>
      )}
    </div>
  );
}
