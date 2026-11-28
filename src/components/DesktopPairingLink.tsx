import { useEffect, useRef, useState } from "react";
import { Check, Copy, Laptop } from "lucide-react";
import { t } from "@/lib/i18n";
import { isTailnetIPv4 } from "../lib/companion-pairing";
import { ConnectionDetail } from "./ConnectionDetail";

/** The manual addresses another desktop can type with the six-digit code:
 * the raw tailnet address first (it still works when a DNS filter breaks
 * MagicDNS), then the MagicDNS name. Each carries the companion port. */
export function desktopPairingAddresses(
  tailnetName: string | null | undefined,
  tailnetAddress: string | null | undefined,
  port: number,
): string[] {
  const addresses: string[] = [];
  if (tailnetAddress && isTailnetIPv4(tailnetAddress)) addresses.push(`${tailnetAddress.trim()}:${port}`);
  const name = tailnetName?.trim().replace(/\.$/, "");
  if (name && name.toLowerCase().endsWith(".ts.net")) addresses.push(`${name}:${port}`);
  return addresses;
}

/** Computer-to-computer pairing beside the phone QR: a desktop cannot scan a
 * QR from another screen, so the same one-time link is offered as text to
 * copy, plus the addresses for typing it in with the code. The link expires
 * with the code and works once; it never contains the long-lived device token. */
export function DesktopPairingLink({ link, addresses }: { link: string; addresses: string[] }) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
      resetTimer.current = window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div data-desktop-pairing-link className="mt-4 w-full max-w-[390px] rounded-xl border border-hairline/40 px-3 py-3 text-left">
      <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
        <Laptop size={15} className="shrink-0 text-ink-secondary" /> {t("remote.desktopLink.title")}
      </div>
      <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">{t("remote.desktopLink.detail")}</p>
      <code className="mt-2 block max-h-16 select-all overflow-y-auto break-all rounded-lg bg-inset px-2 py-1.5 font-mono text-[11px] text-ink">
        {link}
      </code>
      <button
        type="button"
        onClick={() => void copy()}
        className="mt-2 flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:brightness-110"
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
        {copied ? t("remote.serverPairing.copied") : t("remote.serverPairing.copyLink")}
      </button>
      {addresses.length > 0 && (
        <>
          <p className="mt-3 text-[11.5px] leading-relaxed text-ink-secondary">{t("remote.desktopLink.manual")}</p>
          <div className="mt-1.5 flex flex-col gap-1.5">
            {addresses.map((address) => (
              <ConnectionDetail key={address} label={t("phone.code.address")} value={address} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
