// Nexus memory-import offer, once per person (Erick, 2026-11-20).
// Check the Chibitek sign-in first. Signed out or expired: one sign-in
// prompt, and the offer follows as soon as they have signed in. Signed in:
// the offer straight away. Yes sends the handoff to the person's bot, which
// saves the result with import_memories; Not now closes it. It floats in the
// corner and never blocks what the person is doing.
import { useCallback, useEffect, useRef, useState } from "react";

import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { boldRuns, consentBlocks, offerVisible, type NexusImportOfferState } from "@/lib/nexus-import-offer";
import type { StikiProvider, StikiSignInState } from "@/types/ogb";
import { StikiSignInView } from "./StikiSignInSettings";

const primary = "rounded-xl bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50";
const secondary = "rounded-xl bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";

export function NexusImportOfferView({
  state,
  busy,
  stiki,
  onYes,
  onNotNow,
  onDismissSignIn,
  onSignIn,
  onCancelSignIn,
}: {
  state: NexusImportOfferState;
  busy: boolean;
  /** This computer's Chibitek sign-in, when this window can drive it. */
  stiki: StikiSignInState | null;
  onYes: () => void;
  onNotNow: () => void;
  /** Not now on the sign-in prompt: hide it for now; the offer itself stays unanswered. */
  onDismissSignIn: () => void;
  onSignIn: (provider: StikiProvider) => void;
  onCancelSignIn: () => void;
}) {
  if (state.status === "hidden") return null;
  if (state.status === "signIn") {
    return (
      <section aria-label={t("nexusImport.label")} data-nexus-import-offer="sign-in" className="fixed bottom-4 right-4 z-40 w-[min(420px,calc(100vw-2rem))] space-y-2 rounded-2xl border border-white/15 bg-panel/80 p-4 shadow-2xl backdrop-blur-2xl">
        <p className="text-[13.5px] leading-relaxed text-ink">
          {t(state.reason === "expired" ? "nexusImport.signInAgain" : "nexusImport.signIn")}
        </p>
        {stiki ? (
          <StikiSignInView state={stiki} busy={busy} onSignIn={onSignIn} onCancel={onCancelSignIn} onSignOut={() => {}} />
        ) : (
          <p className="text-[12.5px] text-ink-secondary">{t("nexusImport.signInOnComputer")}</p>
        )}
        <button type="button" onClick={onDismissSignIn} disabled={busy} className={secondary}>{t("nexusImport.notNow")}</button>
      </section>
    );
  }
  const { paragraphs, choices } = consentBlocks(state.consentCopy);
  const yes = /\[([^\]]+)\]/.exec(choices ?? "")?.[1] ?? t("nexusImport.yes");
  const no = /\]\s+\[([^\]]+)\]/.exec(choices ?? "")?.[1] ?? t("nexusImport.notNow");
  return (
    <section aria-label={t("nexusImport.label")} data-nexus-import-offer="offer" className="fixed bottom-4 right-4 z-40 w-[min(420px,calc(100vw-2rem))] rounded-2xl border border-white/15 bg-panel/80 p-4 shadow-2xl backdrop-blur-2xl">
      {paragraphs.map((paragraph, index) => (
        <p key={index} className="mb-2 text-[13.5px] leading-relaxed text-ink">
          {boldRuns(paragraph).map((run, at) => (run.bold ? <strong key={at}>{run.text}</strong> : <span key={at}>{run.text}</span>))}
        </p>
      ))}
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={onYes} disabled={busy} className={primary}>{yes}</button>
        <button type="button" onClick={onNotNow} disabled={busy} className={secondary}>{no}</button>
      </div>
    </section>
  );
}

/** Mounted once in the app. Asks the computer what to show; asks again only
 * when the Chibitek sign-in changes, never on a timer. */
export function NexusImportOffer() {
  const { state: app } = useStore();
  const bridge = window.ogb?.remoteClient?.active ? undefined : window.ogb?.stiki;
  const [offer, setOffer] = useState<NexusImportOfferState | null>(null);
  const [stiki, setStiki] = useState<StikiSignInState | null>(null);
  const [busy, setBusy] = useState(false);
  const checking = useRef(false);
  const lastSignedIn = useRef<boolean | null>(null);

  const check = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    try {
      setOffer(await api<NexusImportOfferState>("/api/nexus-memory/import-offer"));
    } catch {
      setOffer(null); // never put an error in the person's way
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    const apply = (next: StikiSignInState | null) => {
      if (!live || !next) return;
      setStiki(next);
      const signedIn = next.status === "signedIn";
      // Signed in just now: the offer follows the sign-in.
      if (lastSignedIn.current === false && signedIn) void check();
      lastSignedIn.current = signedIn;
    };
    const unsubscribe = bridge.onState(apply);
    void bridge.state().then(apply).catch(() => {});
    return () => { live = false; unsubscribe(); };
  }, [bridge, check]);

  if (!offerVisible(offer)) return null;
  const answer = async (choice: "import" | "decline") => {
    setBusy(true);
    try {
      if (choice === "import" && offer.status === "offer") {
        const botId = offer.botId ?? app.bots[0]?.id;
        await api("/api/nexus-memory/import-offer", { method: "POST", body: JSON.stringify({ answer: "import" }) });
        if (botId) await api(`/api/bots/${botId}/messages`, { method: "POST", body: JSON.stringify({ text: offer.message }) });
      } else {
        await api("/api/nexus-memory/import-offer", { method: "POST", body: JSON.stringify({ answer: "decline" }) });
      }
    } catch {
      // Their work is not blocked; the offer comes back on the next launch.
    } finally {
      setOffer(null);
      setBusy(false);
    }
  };
  return (
    <NexusImportOfferView
      state={offer}
      busy={busy}
      stiki={bridge ? stiki : null}
      onYes={() => void answer("import")}
      onNotNow={() => void answer("decline")}
      onDismissSignIn={() => setOffer(null)}
      onSignIn={(provider) => { setBusy(true); void bridge?.signIn(provider).then(setStiki).catch(() => {}).finally(() => setBusy(false)); }}
      onCancelSignIn={() => void bridge?.cancel().then(setStiki).catch(() => {})}
    />
  );
}
