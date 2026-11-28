export const USAGE = `chibi — your team of AI bots, ready in a few steps

  chibi                               set up once, then open your workspace
  chibi setup [--data-dir DIR]
  chibi start [the same options as serve]
  chibi serve [--port 8799] [--data-dir DIR] [--label NAME]
                    [--public-url https://host] [--tailscale | --tunnel | --domain HOST] [--no-pair]
  chibi pair  [--label NAME] [--client] [--phone ios|android]
                    [--public-url https://host]
  chibi sessions [revoke ID]
  chibi status
  chibi login [--email you@example.com]
  chibi logout
  chibi command --bot ID|--group ID --thread ID --text "/goal status" [--port 8799]
  chibi goal --bot ID --thread ID --text "--tokens 100000 objective"
  chibi access list | add EMAIL [--chat-only] | remove EMAIL
  chibi service install [--domain HOST | --tunnel | --tailscale] [--port N] [--data-dir DIR] | uninstall
  chibi browser install [--with-deps] | status
  chibi terminal --bot ID [--place local|vm|cloud] [--thread ID]
  chibi fleet init --domain HOST [--operator USER] | create NAME --admin EMAIL [--member EMAIL] [--brand FILE]
                    [--anthropic-key-file FILE] [--cap USD] [--license-key KEY] [--memory 1G]
                  | list | users NAME add|remove EMAIL [--chat-only] | suspend NAME | resume NAME
                  | delete NAME --yes [--keep-data] | upgrade   (all take --dry-run)
                  | agent [--socket PATH] [--group USER]   (root; installed by init --operator)

setup   choose AI access and optional phone access; keep existing bots and chats
start   same as chibi: use your saved settings and open the workspace
serve   starts the server without prompts and prints a pairing link + QR code
pair    mints a pairing code against a running server (--client: chat only)
sessions lists paired devices; "sessions revoke ID" signs one out
status  what the server says about itself
login   signs this machine in to an Atomic account (an emailed code)
        and reserves its public address for --tunnel
logout  releases that address and signs out
access  who may sign in with an emailed code at /pair: an address or
        @domain; --chat-only gives chat and approvals without settings.
        Takes effect at once, no restart.
service keep the server running across reboots: writes a systemd unit
        (Linux) or a launchd agent (macOS) for the same serve options and
        prints the commands that install it. Install the package
        permanently first (npm install -g @chibitek/chibi).
browser install: the bots' browser engine (agent-browser, pinned) into the
        data dir, and Chrome for Testing into the user's browser cache.
        --with-deps also installs
        the Linux libraries Chrome needs (run as root once). Then run
        browser install as the user running serve, from that user's home.
        status: what the current user and data directory have.
terminal a shell on a bot's computer, like the Computer panel's Terminal
        tab: local (this computer, the default), vm or cloud. Keys go to
        the shell as typed; Ctrl-] closes it.
fleet   many client workspaces on one Linux server, each its own account,
        service, data folder, brand, sign-in list and keys at NAME.HOST
        behind the system Caddy. Plans are printed unless run as root;
        --dry-run always prints. Install the package permanently first.
        init --operator USER also installs the fleet agent, a root service
        on a Unix socket only USER may open, so the workspace running as
        USER manages the others from Settings → Workspaces.

--tailscale  serve over your tailnet: Tailscale terminates HTTPS and the
             link uses this machine's MagicDNS name (needs Tailscale signed in
             and HTTPS certificates enabled for the tailnet)
--tunnel     serve at a public HTTPS address through a Cloudflare tunnel
             from a hosted control plane (set OMB_CONTROL_PLANE_URL; Atomic
             ships none). Run \`chibi login\` once on this machine first.
--domain     serve at https://HOST on your own domain: a pinned Caddy is
             downloaded once and run alongside the server, and gets the
             certificate itself. Point the domain's DNS at this machine and
             open ports 80 and 443.

--no-open   do not open a browser window
--no-pair   skip phone setup and do not print a pairing code
--local     start locally this time, ignoring saved remote-access settings
--quiet     skip the welcome banner (it never shows when output is piped;
            NO_COLOR=1 shows it without color)

Install once with \`npm install -g @chibitek/chibi\`, then type \`chibi\`.
Or run without a global install: \`npx @chibitek/chibi\`. Node 24+ is required.
`;
