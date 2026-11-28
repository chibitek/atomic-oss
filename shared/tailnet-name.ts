/** Where to rename a machine in the tailnet. Its MagicDNS name follows. */
export const TAILSCALE_MACHINES_URL = "https://login.tailscale.com/admin/machines";

/** True when no public CA will issue a certificate for this MagicDNS name.
 *
 * Tailscale derives the first label from the machine name, so "CT - Erick's
 * Mac" becomes `ct---ericks-mac`. A label with hyphens in its third and
 * fourth positions is in the reserved "R-LDH" format (RFC 5891 section
 * 4.2.3.1), which Let's Encrypt refuses as `rejectedIdentifier`. Only `xn--`
 * (a valid IDNA A-label) is exempt. HTTPS through `tailscale serve` or
 * Funnel then fails the TLS handshake, while plain HTTP over the tailnet
 * (WireGuard-encrypted) keeps working. */
export function tailnetNameBlocksHttps(name: string | null | undefined): boolean {
  const label = name?.trim().toLowerCase().replace(/\.$/, "").split(".")[0] ?? "";
  return label.length >= 4 && label.slice(2, 4) === "--" && !label.startsWith("xn--");
}
