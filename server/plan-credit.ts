// Included monthly credit on a provider account (shared/provider-accounts.ts,
// PlanTerms "includedCredit"). Ollama's Team plan includes $1,000 a month;
// unused credit is lost at month end and use past it is billed by Ollama
// (Erick, 2026-11-15). Atomic tracks the credit against its own usage ledger
// (server/usage-ledger.ts): the reported or estimated cost of every turn that
// account ran this calendar month (UTC, like the spend cap in server/spend.ts).
// While credit is left the account is a subscription. Once it is used up an
// overage plan walks with the pay-per-use keys, so the one-time pay-per-use
// notice opens before any overage is spent. The month rolls over on its own:
// nothing carries over.
import { accountProvider, billingWithCredit, planTerms, type Billing } from "../shared/provider-accounts.ts";
import type { InstanceConfig } from "./contracts.ts";
import { readUsage } from "./usage-ledger.ts";

const CACHE_MS = 15_000;
const cache = new Map<string, { at: number; month: string; byInstance: Map<string, number> }>();

const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const costOf = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** Cost booked this month per engine instance, read at most every CACHE_MS. */
export function monthToDateByInstance(dataDir: string, now = new Date()): ReadonlyMap<string, number> {
  const month = monthOf(now);
  const hit = cache.get(dataDir);
  if (hit && hit.month === month && now.getTime() - hit.at < CACHE_MS) return hit.byInstance;
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const byInstance = new Map<string, number>();
  for (const row of readUsage(dataDir, { from, to: now })) {
    byInstance.set(row.instanceId, (byInstance.get(row.instanceId) ?? 0) + costOf(row.costUsd));
  }
  cache.set(dataDir, { at: now.getTime(), month, byInstance });
  return byInstance;
}

/** Forget the cached month (tests, and after a ledger restore). */
export function resetPlanCreditCache() {
  cache.clear();
}

/** The provider an instance is paid through: its added account, else the
 * key-based provider whose driver it runs (the Ollama Cloud main key). */
function providerOf(entry: Pick<InstanceConfig, "driver" | "account">) {
  if (entry.account !== undefined) return accountProvider(entry.account);
  return accountProvider(entry.driver === "ollamaCloud" ? "ollamaCloud" : undefined);
}

export interface PlanCredit {
  monthlyCreditUsd: number;
  spentUsd: number;
  leftUsd: number;
  /** The band this account is in now (billingWithCredit). */
  billing: Billing;
}

/** This account's credit this month, when it has an included-credit plan and
 * a monthly figure (the account's own, else the plan's). Undefined otherwise:
 * then the account is paid exactly as its provider row says. */
export function planCredit(
  instanceId: string,
  entry: Pick<InstanceConfig, "driver" | "account" | "planCreditUsd">,
  spent: ReadonlyMap<string, number>,
): PlanCredit | undefined {
  const provider = providerOf(entry);
  if (!provider) return undefined;
  const terms = planTerms(provider);
  if (terms.kind !== "includedCredit") return undefined;
  const monthlyCreditUsd = entry.planCreditUsd ?? terms.monthlyCreditUsd;
  if (monthlyCreditUsd === undefined || !(monthlyCreditUsd > 0)) return undefined;
  const spentUsd = spent.get(instanceId) ?? 0;
  const leftUsd = Math.max(0, monthlyCreditUsd - spentUsd);
  return { monthlyCreditUsd, spentUsd, leftUsd, billing: billingWithCredit(terms, monthlyCreditUsd - spentUsd) };
}

/** How an engine is paid now: its included credit while that decides, else
 * the billing of the provider account it was added as. Undefined for an
 * engine that is not an account and has no credit (its driver decides). */
export function accountBilling(instanceId: string, entry: Pick<InstanceConfig, "driver" | "account" | "planCreditUsd"> | undefined, dataDir: string): Billing | undefined {
  if (!entry) return undefined;
  const credit = planCredit(instanceId, entry, monthToDateByInstance(dataDir));
  return credit?.billing ?? (entry.account === undefined ? undefined : accountProvider(entry.account)?.billing);
}
