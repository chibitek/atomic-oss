// "Test" on an account row, and who that account is signed in as. One
// component for every row that is an engine: subscription accounts, API-key
// accounts and engine cards. The test is one tiny real turn on that engine
// (POST /api/engines/:instanceId/test), so a pass means turns will work, and
// a pass ends the engine's rest.
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "@/state/store";
import { cn } from "@/lib/cn";
import { engineTestVerdict, type EngineTestVerdict } from "@/lib/engine-test";
import { t } from "@/lib/i18n";
import { accountIdentityLabel, type EngineAccountIdentity, type EngineTestResponse } from "../../shared/engine-test";

/** A real turn can take a while to start a CLI; the server gives up at 90 s. */
const TEST_TIMEOUT_MS = 120_000;

export function AccountTest({ instanceId, account, onTested, className }: {
  instanceId: string;
  /** Who the engine reports it is signed in as; omit where the row already says. */
  account?: EngineAccountIdentity;
  /** Reload the row: a pass may have ended a rest, and the check re-read who is signed in. */
  onTested?: () => void | Promise<void>;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<EngineTestVerdict | null>(null);
  const identity = accountIdentityLabel(account);

  const test = async () => {
    if (busy) return;
    setBusy(true);
    setVerdict(null);
    try {
      const result: EngineTestResponse = await api(`/api/engines/${encodeURIComponent(instanceId)}/test`, { method: "POST", body: "{}", timeoutMs: TEST_TIMEOUT_MS });
      setVerdict(engineTestVerdict(result, identity));
      await Promise.resolve(onTested?.()).catch(() => undefined);
    } catch (cause) {
      setVerdict({ ok: false, text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] text-ink-secondary", className)} data-account-test={instanceId}>
      {identity && <span className="min-w-0 break-all" data-account-identity>{t("engineTest.signedInAs", { account: identity })}</span>}
      <button type="button" disabled={busy} onClick={() => void test()}
        className="inline-flex items-center gap-1.5 rounded-lg border border-hairline/40 px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50">
        {busy && <Loader2 size={12} aria-hidden="true" className="animate-spin" />}
        {busy ? t("keys.testing") : t("keys.test")}
      </button>
      {verdict && <span role="status" className={cn("min-w-0 basis-full break-words leading-relaxed", verdict.ok ? "text-success" : "text-danger")}>{verdict.text}</span>}
    </div>
  );
}
