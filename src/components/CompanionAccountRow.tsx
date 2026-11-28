import { Cloud, LogOut } from "lucide-react";
import { t } from "@/lib/i18n";
import type { PhoneSetupController } from "./PhoneSetupFlow";

/** Advanced → secure access account. Rendered only when this build has a
 * control plane; Chibitek builds have none, so the row would only ever say
 * "not available". */
export function CompanionAccountRow({ controller: c, error }: { controller: PhoneSetupController; error: string | null }) {
  return (
    <div className="border-t border-hairline/30 pt-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <Cloud size={15} className="mt-0.5 shrink-0 text-accent" />
          <div className="min-w-0">
            <div className="text-[13px] text-ink">{t("remote.account.title")}</div>
            <div className="mt-0.5 text-[11.5px] leading-relaxed text-ink-secondary">
              {c.account?.status === "ready"
                ? t("remote.account.signedIn", {
                    email: c.account.email ?? t("remote.account.yourAccount"),
                  })
                : c.account?.status === "connecting"
                  ? t("remote.account.connecting")
                  : c.account?.status === "error"
                    ? c.account.message ?? t("remote.account.error")
                    : t("remote.account.idle")}
            </div>
          </div>
        </div>
        {(c.account?.status === "ready" || c.account?.status === "connecting" || c.account?.status === "error") && (
          <button
            disabled={c.accountBusy}
            onClick={() => void c.accountAct((remote) => remote.signOut())}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-hairline/40 px-2.5 py-1.5 text-[11.5px] text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-40"
          >
            <LogOut size={12} /> {t("remote.account.signOut")}
          </button>
        )}
      </div>
      {c.account?.status === "error" && (
        <button
          disabled={c.accountBusy}
          onClick={c.retryAccount}
          className="mt-3 rounded-lg border border-hairline/40 px-3 py-1.5 text-[12px] text-ink hover:bg-control disabled:opacity-40"
        >
          {c.accountBusy ? t("remote.account.retrying") : t("remote.account.retry")}
        </button>
      )}
      {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
    </div>
  );
}
