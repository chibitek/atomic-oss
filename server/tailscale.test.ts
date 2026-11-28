import { describe, expect, it } from "vitest";

import { classifyTailscaleStderr, explainTailscaleFailure, parseTailscaleStatus, tailscaleServe } from "./tailscale.ts";

describe("tailscale helpers", () => {
  it("reads the MagicDNS name, addresses and state from status --json", () => {
    const status = parseTailscaleStatus("/usr/bin/tailscale", JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: "mini.tail1234.ts.net.", TailscaleIPs: ["100.64.0.7", "fd7a:115c:a1e0::7"] },
    }));
    expect(status).toEqual({ cli: "/usr/bin/tailscale", dnsName: "mini.tail1234.ts.net", addresses: ["100.64.0.7", "fd7a:115c:a1e0::7"], backendState: "Running" });
    expect(parseTailscaleStatus("t", "{}")?.dnsName).toBeNull();
    expect(parseTailscaleStatus("t", "not json")).toBeNull();
  });

  it("classifies stderr into a closed set and never needs the raw text again", () => {
    expect(classifyTailscaleStderr("Logged out.\nLog in at: https://login.tailscale.com/a/tskey-auth-secret")).toBe("not-logged-in");
    expect(classifyTailscaleStderr("failed to connect to local tailscaled; is Tailscale running?")).toBe("not-running");
    expect(classifyTailscaleStderr("Access denied: serve config denied; use 'sudo tailscale set --operator=USER'")).toBe("needs-operator");
    expect(classifyTailscaleStderr("error: HTTPS is not enabled for this tailnet")).toBe("https-not-enabled");
    expect(classifyTailscaleStderr("something else entirely")).toBe("unknown");
    expect(classifyTailscaleStderr(
      "acme: error: 400 :: urn:ietf:params:acme:error:rejectedIdentifier :: invalid label in a reserved format (R-LDH: '??--')",
    )).toBe("reserved-name");
    for (const reason of ["not-installed", "not-logged-in", "not-running", "no-magicdns", "needs-operator", "https-not-enabled", "reserved-name", "unknown"] as const) {
      expect(explainTailscaleFailure(reason).length).toBeGreaterThan(20);
      expect(explainTailscaleFailure(reason)).not.toContain("tskey");
    }
  });

  it("refuses to configure HTTPS serve for a reserved-format MagicDNS label and names the fix", async () => {
    const served = await tailscaleServe({
      // Never executed: the reserved label is refused before any subprocess.
      cli: "/nonexistent/tailscale",
      dnsName: "ct---user-mbp.tail1234.ts.net",
      addresses: ["100.125.39.118"],
      backendState: "Running",
    }, 8799);
    expect(served).toEqual({ failure: "reserved-name" });
    expect(explainTailscaleFailure("reserved-name")).toContain("https://login.tailscale.com/admin/machines");
  });
});
