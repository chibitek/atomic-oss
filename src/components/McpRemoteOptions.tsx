import { t } from "@/lib/i18n";
import type { McpDraft } from "./McpServersPanel";

export function McpRemoteOptions({ draft, onChange }: { draft: McpDraft; onChange: (patch: Partial<McpDraft>) => void }) {
  return (
    <details className="sm:col-span-2">
      <summary className="cursor-pointer text-[12px] font-medium text-ink-secondary">{t("engines.account.advanced")}</summary>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.type")}</span>
          <select
            value={draft.type}
            onChange={(event) => onChange({ type: event.target.value === "sse" ? "sse" : event.target.value === "http" ? "http" : "oauth" })}
            className="mt-1.5 w-full rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 text-[13px] text-ink outline-none focus:border-accent"
          >
            <option value="oauth">{t("mcp.connection.signIn")}</option>
            <option value="http">{t("mcp.type.http")}</option>
            <option value="sse">{t("mcp.type.sse")}</option>
          </select>
        </label>
        {draft.type !== "oauth" && <label className="block sm:col-span-2">
          <span className="text-[12px] font-medium text-ink-secondary">{t("mcp.field.headers")}</span>
          <textarea
            value={draft.headers}
            onChange={(event) => onChange({ headers: event.target.value })}
            placeholder="Authorization: Bearer …"
            rows={4}
            className="mt-1.5 w-full resize-y rounded-lg border border-hairline/60 bg-raised px-3 py-2.5 font-mono text-[12px] text-ink outline-none focus:border-accent"
          />
          <span className="mt-1.5 block text-[11px] text-ink-secondary">{t("mcp.headersHint")}</span>
        </label>}
      </div>
    </details>
  );
}
