# Tailscale standalone CLI discovery

The macOS app executable chooses GUI or CLI mode from its environment.
Finder-launched OMB processes must set `TAILSCALE_BE_CLI=1`, including when
using the self-hosted server's `tailscale serve` support. No installed wrapper,
interactive shell, or change to the user's environment is required.

## Offline verification

```sh
pnpm exec vitest run companion/test/tailscale-cli.test.ts companion/test/listener.test.ts companion/test/endpoints.test.ts companion/test/control.test.ts server/tailscale.test.ts
```

The fixture starts a real loopback companion control server with disposable
device storage and synthetic network interfaces. Every CLI launch is routed to
an offline child process; it never runs the installed Tailscale or changes a
real tailnet. Without the CLI environment flag the child exits successfully
with GUI startup text, reproducing the reported failure.

Assertions cover:

- `POST /tailscale/refresh` recovering a MagicDNS name after a failed probe.
- Advertising `http://fixture.tail1234.ts.net:8787` on the configured companion
  port while preserving the separate hosted HTTPS endpoint.
- Not advertising bare CGNAT IPs as phone routes or opening a pairing window.
- Candidate fallback, clearing stale names, and distinct diagnostics for GUI
  startup, malformed JSON, and a status with no DNS name. Raw output is not logged.
- Explicit CLI mode for self-hosted status, HTTPS Serve, and Serve off.

This proves the discovery/control contract, not a particular customer's
Tailscale installation, iOS transport behavior, or reachability over cellular.
For an end-to-end acceptance check, use a disposable Mac/phone pairing, verify
that Remote access reports the MagicDNS name, then switch the phone from Wi-Fi
to cellular with Tailscale connected on both devices. Keep public tunnel/DNS
failures separate: a hosted URL returning a deployment 404 is not repaired by
successful MagicDNS discovery.

## Explicit Tailscale QR contract

Run `pnpm exec vitest run src/lib/companion-pairing.test.ts` to verify that
choosing Tailscale keeps only tailnet endpoints even when hosted HTTPS is
also advertised. The iOS companion strictly decodes the QR endpoint list
and does not accept the hosted kind; including it rejects the whole invite
before dialing the valid MagicDNS route. The shared selector serves the
phone setup flow, Settings and pairing-route pinning.

For physical acceptance, enable hosted access and Tailscale together on a
disposable pairing, explicitly choose Tailscale, then scan the QR with the
iPhone and connect from cellular with Tailscale on. A unit check does not
prove VPN routing, DNS, firewall rules or connectivity on the phone.
