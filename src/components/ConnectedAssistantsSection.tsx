import { useCallback, useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { lastSeen } from "./ServerPairingCard";
import { Card, SettingRow, Switch } from "./SettingsPrimitives";

/** GET /api/assistants (server/connected-assistants.ts). Never carries a token. */
export interface ConnectedAssistant {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
  allowCreate: boolean;
}

export interface AssistantActivity {
  at: string;
  assistantId: string;
  method: string;
  path: string;
  status: number;
  allowed: boolean;
}

interface AssistantsState {
  assistants: ConnectedAssistant[];
  activity: AssistantActivity[];
  claudeCode: { configured: boolean; cliFound: boolean };
  /** Absent on servers older than editor connections. */
  editors?: EditorStatus[];
}

export interface EditorStatus {
  id: string;
  label: string;
  configPath: string;
  installed: boolean;
  configured: boolean;
}

/** The live Claude Code connection, if there is one. */
export function liveClaudeCode(assistants: ConnectedAssistant[]): ConnectedAssistant | undefined {
  return assistants.find((assistant) => assistant.label === "Claude Code" && assistant.revokedAt === undefined);
}

const button = "rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink disabled:opacity-50";
const quiet = "rounded-md border border-line px-3 py-1.5 text-[13px] text-ink hover:bg-surface disabled:opacity-50";

/** Settings → Connected assistants: connect Claude Code on this Mac to the
 * team with its own narrow token, see what it did, and disconnect it. */
export function ConnectedAssistantsSection() {
  const [state, setState] = useState<AssistantsState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api<AssistantsState>("/api/assistants"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await work();
      if (done) setNotice(done);
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const live = state ? liveClaudeCode(state.assistants) : undefined;
  const connect = () => act(async () => {
    const result = await api<{ method: "cli" | "file"; configPath: string }>("/api/assistants/claude-code/connect", { method: "POST", body: "{}" });
    setNotice(result.method === "cli" ? t("settings.assistants.connectedCli") : t("settings.assistants.connectedFile", { path: result.configPath }));
  });
  const disconnect = (id: string) => act(() => api(`/api/assistants/${id}/revoke`, { method: "POST", body: "{}" }), t("settings.assistants.disconnected"));
  const connectEditor = (editor: EditorStatus) => act(
    () => api(`/api/assistants/editors/${editor.id}/connect`, { method: "POST", body: "{}" }),
    t("settings.assistants.editorConnected", { editor: editor.label, path: editor.configPath }),
  );
  const setAllowCreate = (id: string, allowCreate: boolean) => act(() => api(`/api/assistants/${id}`, { method: "PATCH", body: JSON.stringify({ allowCreate }) }));

  return (
    <div className="space-y-4">
      <Card title={t("settings.assistants.claudeCode")} subtitle={t("settings.assistants.subtitle")}>
        <SettingRow
          title={live ? t("settings.assistants.statusConnected") : t("settings.assistants.statusNotConnected")}
          subtitle={live
            ? (live.lastUsedAt ? t("settings.assistants.lastUsed", { when: lastSeen(live.lastUsedAt) }) : t("settings.assistants.notUsedYet"))
            : t("settings.assistants.connectHint")}
        >
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className={live ? quiet : button} disabled={busy || !state} onClick={connect}>
              {live ? t("settings.assistants.reconnect") : t("settings.assistants.connect")}
            </button>
            {live && (
              <button type="button" className={quiet} disabled={busy} onClick={() => disconnect(live.id)}>
                {t("settings.assistants.disconnect")}
              </button>
            )}
          </div>
        </SettingRow>
        {live && (
          <SettingRow title={t("settings.assistants.allowCreate")} subtitle={t("settings.assistants.allowCreateHint")}>
            <Switch
              checked={live.allowCreate}
              disabled={busy}
              aria-label={t("settings.assistants.allowCreate")}
              onClick={() => setAllowCreate(live.id, !live.allowCreate)}
            />
          </SettingRow>
        )}
        {notice && <div className="mt-3 text-[12px] text-ink-secondary" role="status">{notice}</div>}
        {error && <div className="mt-3 text-[12px] text-danger" role="alert">{error}</div>}
      </Card>

      {state?.editors && (
        <Card title={t("settings.assistants.editors")} subtitle={t("settings.assistants.editorsSubtitle")}>
          {state.editors.map((editor) => {
            const connection = state.assistants.find((assistant) => assistant.label === editor.label && assistant.revokedAt === undefined);
            return (
              <SettingRow
                key={editor.id}
                title={editor.label}
                subtitle={connection
                  ? (connection.lastUsedAt ? t("settings.assistants.lastUsed", { when: lastSeen(connection.lastUsedAt) }) : t("settings.assistants.editorNotUsedYet", { editor: editor.label }))
                  : editor.installed ? t("settings.assistants.statusNotConnected") : t("settings.assistants.editorNotInstalled")}
              >
                <div className="flex flex-wrap justify-end gap-2" data-editor={editor.id}>
                  <button type="button" className={connection ? quiet : button} disabled={busy} onClick={() => connectEditor(editor)}>
                    {connection ? t("settings.assistants.reconnect") : t("settings.assistants.connectEditor")}
                  </button>
                  {connection && (
                    <button type="button" className={quiet} disabled={busy} onClick={() => disconnect(connection.id)}>
                      {t("settings.assistants.disconnect")}
                    </button>
                  )}
                </div>
              </SettingRow>
            );
          })}
        </Card>
      )}

      {state?.assistants.filter(assistant=>assistant.label==="Music Lab" && assistant.revokedAt===undefined).map(assistant=>(
        <Card key={assistant.id} title="Music Lab"><SettingRow title={t("settings.assistants.statusConnected")} subtitle={t("settings.assistants.cannot")}>
          <button type="button" className={quiet} disabled={busy} onClick={()=>disconnect(assistant.id)}>{t("settings.assistants.disconnect")}</button>
        </SettingRow></Card>
      ))}
      <Card title={t("settings.assistants.scopeTitle")}>
        <div className="space-y-2 text-[13px] leading-relaxed text-ink-secondary">
          <p>{t("settings.assistants.can")}</p>
          <p>{t("settings.assistants.cannot")}</p>
        </div>
      </Card>

      {state && state.activity.length > 0 && (
        <Card title={t("settings.assistants.activity")}>
          <ul className="space-y-1 font-mono text-[12px] text-ink-secondary" data-testid="assistant-activity">
            {state.activity.map((row, index) => (
              <li key={`${row.at}-${index}`} className="flex gap-3">
                <span className="shrink-0">{new Date(row.at).toLocaleTimeString()}</span>
                <span className={row.allowed ? "shrink-0" : "shrink-0 text-danger"}>{row.status}</span>
                <span className="truncate">{row.method} {row.path}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
