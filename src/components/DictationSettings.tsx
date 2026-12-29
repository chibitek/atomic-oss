// Settings > General > Dictation: system-wide dictation in any Mac or Windows app (Atomic Dictation,
// docs/chibitek/dictation.md) and the Administrator's HIPAA switch for the
// whole workspace. Minimal on purpose: when the Settings redesign (PR #152)
// lands, these cards move into its "Dictation" page unchanged, and the HIPAA
// card into its workspace or security page.
//
// Everything here goes through window.ogb.dictation (Electron main), except
// HIPAA mode, which the server owns (/api/hipaa) so every part of Atomic
// reads the same switch.
import { useEffect, useState } from "react";
import { Keyboard, Mic, ShieldCheck } from "lucide-react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { DEFAULT_SYSTEM_SHORTCUT, conflictActionKey, dictationErrorKey, dictationPlatform, dictationStatus, formatShortcut, inAppShortcut, shortcutFromEvent, shortcutRefusalKey, syncDictationStrings, type DictationConflict, type DictationPlatform } from "@/lib/system-dictation";
import { ShowAndTellSettings } from "./ShowAndTellSettings";
import { Card, ManagedByOrganization, SettingRow, Switch } from "./SettingsPrimitives";

const FIELD = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";

type Permission = "microphone" | "accessibility" | "inputMonitoring";
type HipaaView = { enabled: boolean; source: string | null; locked: boolean };

function useDictation() {
  const bridge = typeof window !== "undefined" ? window.ogb?.dictation : undefined;
  const [state, setState] = useState<DesktopDictationState | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const refresh = () => bridge.state().then((next) => { if (alive) setState(next); }).catch(() => {});
    void refresh();
    syncDictationStrings();
    const off = bridge.onState((next) => setState(next));
    // permissions change in System Settings, which tells nobody: look again
    const timer = window.setInterval(refresh, 4_000);
    return () => { alive = false; off(); window.clearInterval(timer); };
  }, [bridge]);
  return { bridge, state, setState };
}

export function DictationSettings() {
  const { bridge, state, setState } = useDictation();
  const [error, setError] = useState<string | null>(null);
  const settings = state?.settings ?? null;

  const change = async (patch: Parameters<NonNullable<typeof bridge>["set"]>[0]) => {
    if (!bridge) return false;
    setError(null);
    try {
      setState(await bridge.set(patch));
      return true;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError("shortcut" in patch ? t(shortcutRefusalKey(message, dictationPlatform(state))) : message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, ""));
      return false;
    }
  };

  return (
    <>
      <HipaaCard onChange={() => {
        void bridge?.state().then(setState).catch(() => {});
        void window.ogb?.pointAndAsk?.refresh().catch(() => {});
      }} />
      <ShowAndTellSettings />
      {!bridge ? (
        <Card title={t("dictation.title")} subtitle={t("dictation.support.platform")} />
      ) : !state ? null : (
        <>
          <Card title={t("dictation.title")} subtitle={t("dictation.subtitle")}>
            <SettingRow title={t("dictation.enable.title")} subtitle={t("dictation.enable.subtitle")} message={<StatusLine state={state} />}>
              <Switch
                checked={settings?.enabled === true}
                disabled={state.support !== "ok"}
                aria-label={t("dictation.enable.title")}
                onClick={() => void change({ enabled: !settings?.enabled })}
              />
            </SettingRow>
            {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
          </Card>
          {state.support === "ok" && settings?.enabled && (
            <>
              {dictationPlatform(state) === "win32" ? <WindowsMicrophoneCard state={state} /> : <PermissionsCard state={state} />}
              <ShortcutCard settings={settings} conflicts={state.conflicts ?? []} change={change} platform={dictationPlatform(state)} />
              {dictationPlatform(state) === "win32" ? <WindowsEngineCard state={state} /> : <EngineCard state={state} change={change} />}
              <AutoCorrectCard state={state} change={change} />
              <AppsCard settings={settings} change={change} />
            </>
          )}
        </>
      )}
    </>
  );
}

function StatusLine({ state }: { state: DesktopDictationState }) {
  const status = dictationStatus(state);
  const color = status.tone === "ok" ? "text-success" : status.tone === "warn" ? "text-danger" : "text-ink-secondary";
  const code = state.lastError?.code;
  return (
    <div className="space-y-1">
      <p role="status" className={color}>{t(status.key, status.params)}</p>
      {code && state.settings?.enabled && <p className="text-ink-secondary">{t("dictation.lastError", { problem: t(dictationErrorKey(code)) })}</p>}
    </div>
  );
}

const PERMISSION_KEYS: Record<Permission, { title: "dictation.permission.microphone" | "dictation.permission.accessibility" | "dictation.permission.inputMonitoring";
  why: "dictation.permission.microphoneWhy" | "dictation.permission.accessibilityWhy" | "dictation.permission.inputMonitoringWhy" }> = {
  microphone: { title: "dictation.permission.microphone", why: "dictation.permission.microphoneWhy" },
  accessibility: { title: "dictation.permission.accessibility", why: "dictation.permission.accessibilityWhy" },
  inputMonitoring: { title: "dictation.permission.inputMonitoring", why: "dictation.permission.inputMonitoringWhy" },
};

function PermissionsCard({ state }: { state: DesktopDictationState }) {
  const bridge = window.ogb?.dictation;
  const kinds: Permission[] = state.settings?.trigger === "rightOption" ? ["microphone", "accessibility", "inputMonitoring"] : ["microphone", "accessibility"];
  return (
    <Card title={t("dictation.permissions.title")} subtitle={t("dictation.permissions.subtitle")}>
      {kinds.map((kind) => {
        const value = state.status?.permissions?.[kind];
        const granted = value === "granted";
        return (
          <SettingRow key={kind} title={t(PERMISSION_KEYS[kind].title)} subtitle={t(PERMISSION_KEYS[kind].why)}
            message={<span className={granted ? "text-success" : "text-ink-secondary"}>{t(granted ? "dictation.permission.granted" : value === "denied" ? "dictation.permission.denied" : "dictation.permission.notAsked")}</span>}>
            {!granted && (
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="ui-button" onClick={() => void bridge?.requestPermission(kind).catch(() => {})}>
                  {t("dictation.permission.allow")}
                </button>
                <button type="button" className="ui-button" onClick={() => void bridge?.openPrivacySettings(kind)}>
                  {t("dictation.permission.openSettings")}
                </button>
              </div>
            )}
          </SettingRow>
        );
      })}
    </Card>
  );
}

type Change = (patch: Parameters<NonNullable<NonNullable<Window["ogb"]>["dictation"]>["set"]>[0]) => Promise<boolean>;

function ShortcutCard({ settings, conflicts, change, platform }: { settings: DesktopDictationSettings; conflicts: readonly DictationConflict[]; change: Change; platform: DictationPlatform }) {
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") return setRecording(false);
      const shortcut = shortcutFromEvent(event, platform);
      if (!shortcut) return;
      setRecording(false);
      void change({ shortcut, trigger: "chord" });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, change, platform]);
  const option = (trigger: "chord" | "rightOption", title: string, subtitle: string) => (
    <label className={cn("flex cursor-pointer gap-3 rounded-lg p-3", settings.trigger === trigger ? "bg-control" : "hover:bg-control/50")}>
      <input type="radio" name="dictation-trigger" className="mt-1" checked={settings.trigger === trigger} onChange={() => void change({ trigger })} />
      <span className="min-w-0">
        <span className="block text-[14px] font-medium text-ink">{title}</span>
        <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-secondary">{subtitle}</span>
      </span>
    </label>
  );
  return (
    <Card title={t("dictation.shortcut.title")} subtitle={t("dictation.shortcut.subtitle", { inApp: formatShortcut(inAppShortcut(), platform) })}>
      <div className="space-y-2">
        {option("chord", t("dictation.shortcut.chord", { shortcut: formatShortcut(settings.shortcut, platform) }), t(platform === "win32" ? "dictation.shortcut.chordWhyWindows" : "dictation.shortcut.chordWhy"))}
        {settings.trigger === "chord" && (
          <div className="flex items-center gap-2 pl-9">
            <button type="button" className="ui-button" onClick={() => setRecording(!recording)} aria-pressed={recording}>
              <Keyboard size={13} aria-hidden />
              {recording ? t("dictation.shortcut.recording") : t("dictation.shortcut.change")}
            </button>
            {settings.shortcut !== DEFAULT_SYSTEM_SHORTCUT && (
              <button type="button" className="ui-button" onClick={() => void change({ shortcut: DEFAULT_SYSTEM_SHORTCUT })}>
                {t("dictation.shortcut.reset", { shortcut: formatShortcut(DEFAULT_SYSTEM_SHORTCUT, platform) })}
              </button>
            )}
          </div>
        )}
        {settings.trigger === "chord" && conflicts.length > 0 && (
          <div className="ml-9 rounded-lg border border-hairline/40 p-3">
            <p className="text-[13px] font-medium text-ink">{t("dictation.shortcut.conflictsTitle", { shortcut: formatShortcut(settings.shortcut, platform) })}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">{t("dictation.shortcut.conflictsWhy", { shortcut: formatShortcut(settings.shortcut, platform) })}</p>
            <div className="mt-2 space-y-1">
              {conflicts.map((app) => {
                const on = !settings.disabledApps.includes(app.bundleId);
                return (
                  <SettingRow key={app.bundleId} title={app.name} subtitle={t(conflictActionKey(app.action))}>
                    <Switch checked={on} aria-label={t("dictation.apps.toggle", { app: app.name })}
                      onClick={() => void change({ appEnabled: { bundleId: app.bundleId, enabled: !on } })} />
                  </SettingRow>
                );
              })}
            </div>
          </div>
        )}
        {platform !== "win32" && option("rightOption", t("dictation.shortcut.rightOption"), t("dictation.shortcut.rightOptionWhy"))}
      </div>
    </Card>
  );
}

function EngineCard({ state, change }: { state: DesktopDictationState; change: Change }) {
  const settings = state.settings!;
  const engine = state.status?.engine ?? {};
  const bridge = window.ogb?.dictation;
  const line = (kind: "apple" | "parakeet") => {
    const info = engine[kind];
    if (engine.downloading?.engine === kind) return t("dictation.engine.downloading", { percent: Math.round(engine.downloading.fraction * 100) });
    if (!info?.supported) return t(kind === "apple" ? "dictation.engine.appleUnsupported" : "dictation.engine.parakeetUnsupported");
    return t(info.installed ? "dictation.engine.ready" : "dictation.engine.notDownloaded");
  };
  return (
    <Card title={t("dictation.engine.title")} subtitle={t("dictation.engine.subtitle")}>
      <SettingRow title={t("dictation.engine.choice")}>
        <select className={FIELD} value={settings.engine} aria-label={t("dictation.engine.choice")}
          onChange={(event) => void change({ engine: event.target.value as DesktopDictationSettings["engine"] })}>
          <option value="auto">{t("dictation.engine.auto")}</option>
          <option value="apple">{t("dictation.engine.apple")}</option>
          <option value="parakeet">{t("dictation.engine.parakeet")}</option>
        </select>
      </SettingRow>
      <SettingRow title={t("dictation.engine.apple")} subtitle={t("dictation.engine.appleWhy")} message={<span className="text-ink-secondary">{line("apple")}</span>}>
        {engine.active === "apple" && <span className="text-[12px] text-success">{t("dictation.engine.inUse")}</span>}
      </SettingRow>
      <SettingRow title={t("dictation.engine.parakeet")} subtitle={t("dictation.engine.parakeetWhy")} message={<span className="text-ink-secondary">{line("parakeet")}</span>}>
        {engine.active === "parakeet" ? (
          <span className="text-[12px] text-success">{t("dictation.engine.inUse")}</span>
        ) : engine.parakeet?.supported && !engine.parakeet.installed && !engine.downloading ? (
          <button type="button" className="ui-button" onClick={() => void bridge?.downloadEngine("parakeet").catch(() => {})}>{t("dictation.engine.download")}</button>
        ) : null}
      </SettingRow>
    </Card>
  );
}

/** Windows asks about the microphone only (Windows Settings > Privacy >
 * Microphone); there is no Accessibility or Input Monitoring switch. */
function WindowsMicrophoneCard({ state }: { state: DesktopDictationState }) {
  const bridge = window.ogb?.dictation;
  const blocked = state.status?.permissions?.microphone === "denied";
  return (
    <Card title={t("dictation.permissions.title")}>
      <SettingRow title={t("dictation.permission.microphone")} subtitle={t("dictation.permission.microphoneWhyWindows")}
        message={<span className={blocked ? "text-danger" : "text-success"}>{t(blocked ? "dictation.permission.windowsBlocked" : "dictation.permission.windowsOk")}</span>}>
        <button type="button" className="ui-button" onClick={() => void bridge?.openPrivacySettings("microphone")}>
          {t("dictation.permission.openWindowsSettings")}
        </button>
      </SettingRow>
    </Card>
  );
}

/** Parakeet (sherpa-onnx, on this PC) once its model is downloaded; Windows'
 * own recognizer (System.Speech) without it, or if Parakeet fails to start. */
function WindowsEngineCard({ state }: { state: DesktopDictationState }) {
  const bridge = window.ogb?.dictation;
  const engine = state.status?.engine ?? {};
  const languages = engine.windows?.languages ?? [];
  const missing = engine.unsupported === true;
  const parakeet = engine.parakeet;
  const parakeetLine = engine.downloading?.engine === "parakeet"
    ? t("dictation.engine.downloading", { percent: Math.round(engine.downloading.fraction * 100) })
    : !parakeet?.supported ? t("dictation.engine.parakeetWindowsUnsupported")
    : parakeet.failed ? t("dictation.engine.parakeetWindowsFailed")
    : t(parakeet.installed ? "dictation.engine.ready" : "dictation.engine.notDownloaded");
  return (
    <Card title={t("dictation.engine.title")}>
      <SettingRow title={t("dictation.engine.parakeet")} subtitle={t("dictation.engine.parakeetWindowsWhy")}
        message={<span className={parakeet?.failed ? "text-danger" : "text-ink-secondary"}>{parakeetLine}</span>}>
        {engine.active === "parakeet" ? (
          <span className="text-[12px] text-success">{t("dictation.engine.inUse")}</span>
        ) : parakeet?.supported && !parakeet.installed && !engine.downloading ? (
          <button type="button" className="ui-button" onClick={() => void bridge?.downloadEngine("parakeet").catch(() => {})}>{t("dictation.engine.download")}</button>
        ) : null}
      </SettingRow>
      <SettingRow title={t("dictation.engine.windows")} subtitle={t("dictation.engine.windowsWhy")}
        message={<span className={missing ? "text-danger" : "text-ink-secondary"}>{missing ? t("dictation.engine.windowsMissing") : languages.length ? t("dictation.engine.windowsLanguages", { languages: languages.join(", ") }) : null}</span>}>
        {engine.active === "windows" ? <span className="text-[12px] text-success">{t("dictation.engine.inUse")}</span> : null}
        <button type="button" className="ui-button" onClick={() => void bridge?.downloadEngine("windows").catch(() => {})}>
          {t("dictation.engine.windowsAddLanguage")}
        </button>
      </SettingRow>
    </Card>
  );
}

export function AutoCorrectCard({ state, change }: { state: DesktopDictationState; change: Change }) {
  const settings = state.settings!;
  const hipaa = state.hipaa?.enabled === true;
  // Polls and state events must not replace an unsaved vocabulary draft.
  const [draft, setDraft] = useState<string | null>(null);
  const words = draft ?? settings.vocabulary.join("\n");
  return (
    <Card title={t("dictation.correct.title")} subtitle={t("dictation.correct.subtitle")}>
      <SettingRow title={t("dictation.correct.enable")} subtitle={t("dictation.correct.enableWhy")}>
        <Switch checked={settings.autoCorrect} aria-label={t("dictation.correct.enable")} onClick={() => void change({ autoCorrect: !settings.autoCorrect })} />
      </SettingRow>
      <SettingRow title={t("dictation.correct.subscriptions")}
        subtitle={hipaa ? t("dictation.correct.subscriptionsHipaa") : t("dictation.correct.subscriptionsWhy")}>
        <Switch checked={settings.useSubscriptions && !hipaa} disabled={hipaa || !settings.autoCorrect} aria-label={t("dictation.correct.subscriptions")}
          onClick={() => void change({ useSubscriptions: !settings.useSubscriptions })} />
      </SettingRow>
      <div className="border-t border-hairline/40 pt-4">
        <label className="block text-[14px] font-medium text-ink" htmlFor="dictation-words">{t("dictation.words.title")}</label>
        <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{t("dictation.words.subtitle")}</p>
        <textarea id="dictation-words" className={`${FIELD} mt-2 h-24 resize-y font-mono text-[12px]`} value={words}
          placeholder={t("dictation.words.placeholder")}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={async () => {
            if (draft === null) return;
            const submitted = draft;
            const saved = await change({ vocabulary: submitted.split("\n").map((word) => word.trim()).filter(Boolean) });
            if (saved) setDraft((current) => current === submitted ? null : current);
          }} />
      </div>
    </Card>
  );
}

function AppsCard({ settings, change }: { settings: DesktopDictationSettings; change: Change }) {
  return (
    <Card title={t("dictation.apps.title")} subtitle={t("dictation.apps.subtitle")}>
      {settings.recentApps.length === 0 ? (
        <p className="text-[13px] text-ink-secondary">{t("dictation.apps.empty")}</p>
      ) : settings.recentApps.map((app) => {
        const on = !settings.disabledApps.includes(app.bundleId);
        return (
          <SettingRow key={app.bundleId} title={app.name} subtitle={app.bundleId}>
            <Switch checked={on} aria-label={t("dictation.apps.toggle", { app: app.name })}
              onClick={() => void change({ appEnabled: { bundleId: app.bundleId, enabled: !on } })} />
          </SettingRow>
        );
      })}
    </Card>
  );
}

/** The workspace's HIPAA mode. Shown to everyone, changed by an Administrator. */
function HipaaCard({ onChange }: { onChange: () => void }) {
  const admin = useOwnerOrAdmin();
  const [hipaa, setHipaa] = useState<HipaaView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<HipaaView>("/api/hipaa").then((value) => { if (alive) setHipaa(value); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!hipaa) return null;
  const toggle = async () => {
    setError(null);
    try {
      setHipaa(await api<HipaaView>("/api/hipaa", { method: "PUT", body: JSON.stringify({ enabled: !hipaa.enabled }) }));
      onChange();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const note = hipaa.source === "mdm" ? null : hipaa.source === "environment" ? t("dictation.hipaa.environment") : admin === false ? t("dictation.hipaa.adminOnly") : null;
  return (
    <Card>
      <SettingRow
        title={t("dictation.hipaa.title")}
        subtitle={<span className="inline-flex items-start gap-1.5"><ShieldCheck size={13} className="mt-0.5 shrink-0" aria-hidden />{t("dictation.hipaa.subtitle")}</span>}
        message={note || error ? <span className={error ? "text-danger" : "text-ink-secondary"}>{error ?? note}</span> : undefined}
      >
        <div className="flex items-center justify-end gap-2">
          {hipaa.source === "mdm" && <ManagedByOrganization />}
          <Switch checked={hipaa.enabled} disabled={hipaa.locked || admin !== true} aria-label={t("dictation.hipaa.title")} onClick={() => void toggle()} />
        </div>
      </SettingRow>
    </Card>
  );
}

/** For the Settings nav. */
export const DictationIcon = Mic;
