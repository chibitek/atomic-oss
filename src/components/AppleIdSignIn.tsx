// Settings → Accounts → Apple, where Atomic has no Mac to read calendars from: the Apple ID and app-specific password
// for iCloud Calendar. The server checks them with iCloud before it keeps them, and never sends the password back.
import { useState } from "react";

import { t } from "@/lib/i18n";

const inputClass = "w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-[13px] text-ink outline-none focus:border-accent disabled:opacity-50";

export function AppleIdSignIn({ busy, onSignIn }: { busy: boolean; onSignIn: (appleId: string, password: string) => Promise<void> }) {
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const submit = async () => {
    await onSignIn(appleId, password);
    setPassword("");
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
        {t("accounts.icloud.appleId")}
        <input value={appleId} onChange={(event) => setAppleId(event.target.value)} autoComplete="off" required maxLength={320} disabled={busy} className={inputClass} />
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
        {t("accounts.icloud.password")}
        <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" required maxLength={256} disabled={busy} className={inputClass} />
      </label>
      <a href="https://account.apple.com/account/manage" target="_blank" rel="noopener noreferrer" className="w-fit text-[12px] text-accent hover:underline">
        {t("accounts.icloud.getPassword")}
      </a>
      <button type="submit" disabled={busy || !appleId.trim() || !password.trim()}
        className="w-fit rounded-lg bg-accent px-3 py-1.5 text-[12.5px] text-white disabled:opacity-50">
        {t("accounts.icloud.signIn")}
      </button>
    </form>
  );
}
