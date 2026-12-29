// Settings > General > "Open links in": the default browser, or one profile
// of Chrome, Edge or Brave. Sign-in pages open there, so a person with a work
// and a personal Chrome profile signs in with the right account
// (electron/browser-choice.mjs). Desktop app only.
import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { SettingRow } from "./SettingsPrimitives";

const DEFAULT_VALUE = "default";

/** One <option> value per choice: "default", or "chrome:Profile 2". */
export function choiceValue(choice: BrowserChoice | null | undefined): string {
  if (!choice || choice.browser === "default") return DEFAULT_VALUE;
  return `${choice.browser}:${choice.profileDirectory}`;
}

export function choiceFromValue(value: string, browsers: readonly BrowserWithProfiles[]): BrowserChoice {
  if (value === DEFAULT_VALUE) return { browser: "default" };
  const split = value.indexOf(":");
  const browser = browsers.find((entry) => entry.id === value.slice(0, split));
  const profile = browser?.profiles.find((entry) => entry.directory === value.slice(split + 1));
  if (!browser || !profile) return { browser: "default" };
  return { browser: browser.id, profileDirectory: profile.directory, profileName: profileText(profile) };
}

function profileText(profile: { name: string; email?: string }): string {
  return profile.email && profile.email !== profile.name ? `${profile.name} (${profile.email})` : profile.name;
}

export function BrowserChoiceView({
  browsers,
  value,
  saving,
  saved,
  error,
  onChange,
}: {
  browsers: readonly BrowserWithProfiles[];
  value: string;
  saving?: boolean;
  saved?: boolean;
  error?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <SettingRow
      title={t("settings.browser.title")}
      subtitle={t("settings.browser.subtitle")}
      message={error ? <p role="alert">{t("settings.profiles.saveError")}</p> : saved ? <p role="status" className="text-ink-secondary">{t("settings.browser.saved")}</p> : null}
    >
      <select
        value={value}
        disabled={saving}
        aria-label={t("settings.browser.title")}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-8 w-full max-w-[240px] rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink focus:border-focus disabled:cursor-wait disabled:opacity-50"
      >
        <option value={DEFAULT_VALUE}>{t("settings.browser.default")}</option>
        {browsers.filter((browser) => browser.profiles.length > 0).map((browser) => (
          <optgroup key={browser.id} label={browser.name}>
            {browser.profiles.map((profile) => (
              <option key={profile.directory} value={`${browser.id}:${profile.directory}`}>
                {profileText(profile)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </SettingRow>
  );
}

export function BrowserChoiceRow() {
  const [browsers, setBrowsers] = useState<BrowserWithProfiles[] | null>(null);
  const [value, setValue] = useState(DEFAULT_VALUE);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    void window.ogb?.browserChoices?.().then((result) => {
      if (!live) return;
      setBrowsers(result.browsers);
      setValue(choiceValue(result.choice));
    }, () => {});
    return () => void (live = false);
  }, []);
  // Nothing to choose between: no supported browser with a profile here.
  if (!browsers || !browsers.some((browser) => browser.profiles.length > 0)) return null;
  const change = async (next: string) => {
    setSaving(true);
    setSaved(false);
    setError(false);
    try {
      const choice = await window.ogb?.setBrowserChoice?.(choiceFromValue(next, browsers));
      setValue(choiceValue(choice));
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };
  return <BrowserChoiceView browsers={browsers} value={value} saving={saving} saved={saved} error={error} onChange={(next) => void change(next)} />;
}
