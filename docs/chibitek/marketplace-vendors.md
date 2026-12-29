# Marketplace vendor record

This is the record of every vendor checked for Atomic's Marketplace (Settings > Marketplace > Discover), featured or not. The catalog itself lives in `shared/mcp-featured.ts`. Add a row here whenever a vendor is checked, so the next review starts from what is already known.

## Catalog, search and install

The featured list below is only the front shelf. Search covers the official MCP
registry live, and any result that Atomic can run installs from the app with no
code change: hosted servers (streamable HTTP and SSE), npm packages, PyPI
packages (Atomic downloads `uv` when it is missing) and Docker images (Docker
must be installed). MCPB bundles, Cargo and NuGet packages are listed but
cannot be added yet.

Anyone can publish to the registry, so an entry never decides how its launcher
runs. Only the options in `server/mcp-registry-launch.ts` are used: `-y` for
npx; `--with`, `--python` and
`--from` the same package for uvx, running only the package's own command; environment
values, named volumes and tighter limits for Docker. An entry that asks for
anything else, that sets an environment value the launcher reads, that is `mcp-remote` itself, or that needs a secret on a command
line or in an address, is listed but cannot be added. The rule below is for what Atomic itself recommends.

The **chieOS** shelf lists every chieOS app's own MCP server
(`CHIEOS_MCP_SERVERS`). Each uses the person's chieOS sign-in, and each server
decides who may use it from that subscription. That sign-in is sent only when the
address the bridge connects to is on that list (`takesStikiCredential`).

## The rule

A vendor is featured only when its own, vendor-run remote MCP server can be added through the bundled `mcp-remote@0.14.3` sign-in bridge. That means an unauthenticated MCP `initialize` request answers either a real MCP reply (an open server) or `401` with OAuth metadata whose authorization server lists a `registration_endpoint` (dynamic client registration). A vendor that answers `403` to an unknown client, needs a client app registered with it first, only accepts an allowlist of clients, or runs no hosted server is not featured.

Brokers and aggregators (Composio, Pipedream, Make, n8n, Truto, MCPBundles and the like) and community or third-party servers for a vendor are never featured. Zapier is the one exception: allowed by Erick 2026-10-09.

## Method (2026-10-09)

Each endpoint got an unauthenticated `POST` of a JSON-RPC `initialize` request with `Content-Type: application/json` and `Accept: application/json, text/event-stream`. For a `401` or `403`, the probe read the `WWW-Authenticate` header's `resource_metadata`, then the protected-resource document (`/.well-known/oauth-protected-resource...`), then the authorization server metadata (`/.well-known/oauth-authorization-server` or `openid-configuration`) and recorded whether it lists `registration_endpoint`. Open servers also got an unauthenticated `tools/list`. Nothing was signed in to, no account was created, no client was registered and no credentials were sent. "DCR" below means the metadata lists a `registration_endpoint`; "CIMD only" means it offers client ID metadata documents but no registration endpoint, which the pinned bridge does not use.

All transports are streamable HTTP unless the row says SSE.

## Featured

| Vendor | Category | Endpoint | Probe 2026-10-09 | Source |
| --- | --- | --- | --- | --- |
| Pax8 | msp | `https://mcp.pax8.com/v1/mcp` | 401, DCR | Endpoint metadata on pax8.com |
| Huntress | security | `https://api.huntress.io/v1/mcp` | 401, DCR | [Huntress blog](https://www.huntress.com/blog/huntress-mcp-server) (setup article at support.huntress.io) |
| JumpCloud (administrators) | security | `https://mcp.jumpcloud.com/v1` | 401, DCR | [JumpCloud support](https://jumpcloud.com/support/get-started-jumpcloud-mcp-server) |
| Vanta | security | `https://mcp.vanta.com/mcp` | 401, DCR | Endpoint metadata on vanta.com |
| Semgrep | security | `https://mcp.semgrep.ai/mcp` | 401, DCR | Endpoint metadata on semgrep.dev |
| Socket | security | `https://mcp.socket.dev/` | 200, open MCP reply | Endpoint on socket.dev |
| Zapier (allowed by Erick 2026-10-09) | productivity | `https://mcp.zapier.com/api/v1/connect` | 401, DCR | [Zapier docs](https://docs.zapier.com/mcp/get-started/connect) |
| monday.com | productivity | `https://mcp.monday.com/mcp` | 401, DCR | Endpoint metadata on monday.com |
| ClickUp | productivity | `https://mcp.clickup.com/mcp` | 401, DCR | Endpoint metadata on clickup.com |
| Calendly | productivity | `https://mcp.calendly.com` | 401, DCR | Endpoint metadata on calendly.com |
| Fireflies | productivity | `https://api.fireflies.ai/mcp` | 401, DCR | Endpoint metadata on fireflies.ai |
| Otter | productivity | `https://mcp.otter.ai/mcp` | 401, DCR | Endpoint metadata on otter.ai |
| Todoist | productivity | `https://ai.todoist.net/mcp` | 401, DCR | Endpoint metadata on todoist.com |
| Jotform | productivity | `https://mcp.jotform.com/` | 401, DCR | Endpoint metadata on jotform.com |
| Egnyte | productivity | `https://mcp-server.egnyte.com/mcp` | 401, DCR | Endpoint metadata on egnyte.com |
| Intercom | crm | `https://mcp.intercom.com/mcp` | 401, DCR | Endpoint metadata on intercom.com |
| Pipedrive | crm | `https://mcp.pipedrive.ai/mcp` | 401, DCR | [Pipedrive support](https://support.pipedrive.com/en/article/mcp-claude) |
| Apollo.io | crm | `https://mcp.apollo.io/mcp` | 401, DCR | Endpoint metadata on apollo.io |
| Attio | crm | `https://mcp.attio.com/mcp` | 401, DCR | Endpoint metadata on attio.com |
| Close | crm | `https://mcp.close.com/mcp` | 401, DCR | Endpoint metadata on close.com |
| ZoomInfo | crm | `https://mcp.zoominfo.com/mcp` | 401, DCR | Endpoint metadata on zoominfo.com |
| Gong | crm | `https://mcp.gong.io/mcp` | 401, DCR | Endpoint metadata on gong.io |
| Klaviyo | crm | `https://mcp.klaviyo.com/mcp` | 401, DCR | Endpoint metadata on klaviyo.com |
| Ramp | finance | `https://mcp.ramp.com/mcp` | 401, DCR | Endpoint metadata on ramp.com |
| Mercury | finance | `https://mcp.mercury.com/mcp` | 401, DCR | Endpoint metadata on mercury.com |
| Brex | finance | `https://api.brex.com/mcp` | 401, DCR | Endpoint metadata on brex.com |
| Expensify | finance | `https://mcp.expensify.com/mcp/` | 401, DCR (the path without the trailing slash answers 308) | Endpoint metadata on expensify.com |
| Paddle | payments | `https://mcp.paddle.com/mcp` | 401, DCR | Endpoint metadata on paddle.com |
| Miro | design | `https://mcp.miro.com/` | 401, DCR | Endpoint metadata on miro.com |
| Gamma | design | `https://mcp.gamma.app/mcp` | 401, DCR | Endpoint metadata on gamma.app |
| Wix | design | `https://mcp.wix.com/mcp` | 401, DCR | Endpoint metadata on wix.com |
| HeyGen | design | `https://mcp.heygen.com/mcp/v1/` | 401, DCR | Endpoint metadata on heygen.com |
| Looki | productivity | `https://open.looki.ai/mcp` | 401, DCR (checked 2026-12-26) | [Looki docs](https://platform.looki.ai/en) |
| Higgsfield | design | `https://mcp.higgsfield.ai/mcp` | 401, DCR | Endpoint metadata on higgsfield.ai |
| Squarespace Domains | design | `https://mcp.squarespace.com/mcp` | 200, open MCP reply (one tool, domain search) | Endpoint on squarespace.com |
| Airtable | data | `https://mcp.airtable.com/mcp` | 401, DCR | Endpoint metadata on airtable.com |
| PostHog | data | `https://mcp.posthog.com/mcp` | 401, DCR | Endpoint metadata on posthog.com |
| Perplexity | data | `https://api.perplexity.ai/mcp` | 401, DCR | Endpoint metadata on perplexity.ai |
| Exa | data | `https://mcp.exa.ai/mcp` | 200, open MCP reply | Endpoint on exa.ai |
| Tavily | data | `https://mcp.tavily.com/mcp/` | 401, DCR | Endpoint metadata on tavily.com |
| Microsoft Learn | dev | `https://learn.microsoft.com/api/mcp` | 200, open MCP reply (SSE framed reply over streamable HTTP) | Endpoint on learn.microsoft.com |
| Cloudflare (API) | dev | `https://mcp.cloudflare.com/mcp` | 401, DCR | Endpoint metadata on cloudflare.com |
| GitLab | dev | `https://gitlab.com/api/v4/mcp` | 401, DCR | Endpoint metadata on gitlab.com |
| Netlify | dev | `https://netlify-mcp.netlify.app/mcp` | 401, DCR | Endpoint metadata on netlify.app |
| Railway | dev | `https://mcp.railway.com` | 401, DCR | Endpoint metadata on railway.com |
| Neon | dev | `https://mcp.neon.tech/mcp` | 401, DCR | Endpoint metadata on neon.tech |
| Prisma | dev | `https://mcp.prisma.io/mcp` | 401, DCR | Endpoint metadata on prisma.io |
| Postman | dev | `https://mcp.postman.com/mcp` | 401, DCR | Endpoint metadata on postman.com |
| Datadog | dev | `https://mcp.datadoghq.com/api/unstable/mcp-server/mcp` | 401, DCR (US1 site) | [Datadog docs](https://docs.datadoghq.com/bits_ai/mcp_server/setup/) |
| Grafana Cloud | dev | `https://mcp.grafana.com/mcp` | 401, DCR (public preview) | [Grafana docs](https://grafana.com/docs/grafana-cloud/ai-tools/mcp-servers/cloud-mcp/) |
| Honeycomb | dev | `https://mcp.honeycomb.io/mcp` | 401, DCR | Endpoint metadata on honeycomb.io |
| Buildkite | dev | `https://mcp.buildkite.com/mcp` | 401, DCR | Endpoint metadata on buildkite.com |
| Sanity | dev | `https://mcp.sanity.io` | 401, DCR | Endpoint metadata on sanity.io |
| Resend | dev | `https://mcp.resend.com/mcp` | 401, DCR | Endpoint metadata on resend.com |
| Stytch | dev | `https://mcp.stytch.dev/mcp` | 401, DCR | Endpoint metadata on stytch.dev |

Cloudflare's per-product servers (`bindings`, `observability`, `builds`, `logs`, `dns-analytics`, `browser`, `radar` under `*.mcp.cloudflare.com/mcp`) also answer 401 with DCR. They are covered by the Cloudflare API server above and are not listed separately. JumpCloud's end-user server (`https://usermcp.jumpcloud.com/v1`) also qualifies; only the administrator server is featured.

## Featured earlier, re-checked 2026-10-09

| Vendor | Endpoint | Probe 2026-10-09 | Note |
| --- | --- | --- | --- |
| GitHub | `https://api.githubcopilot.com/mcp/` | 401, no `registration_endpoint` (issuer github.com/login/oauth) | Kept. Flag for review: the bridge cannot register itself; sign-in may need a GitHub OAuth app. |
| Asana | `https://mcp.asana.com/v2/mcp` | 401, no `registration_endpoint` (issuer app.asana.com) | Kept. Flag for review, same reason. |
| HubSpot | `https://mcp.hubspot.com/` | 401, no `registration_endpoint` | Kept. Flag for review, same reason. |
| Notion, Linear, Atlassian, Sentry, Vercel, Supabase, Canva, Webflow, Stripe, PayPal, Dropbox, Granola | as in the catalog | 401, DCR | Still qualify. |
| Square | `https://mcp.squareup.com/sse` (SSE) | 401, DCR | Still qualifies. |
| Cloudflare Docs, Hugging Face | as in the catalog | 200, open MCP reply | Still qualify. |

## Not featured

| Vendor | Endpoint checked | Probe 2026-10-09 | Reason | Source |
| --- | --- | --- | --- | --- |
| Microsoft 365 / Graph (Microsoft MCP Server for Enterprise) | `https://mcp.svc.cloud.microsoft/enterprise` | 401, Entra ID, no DCR | Needs a client app registered in each tenant's Entra ID plus admin consent | [Microsoft Learn](https://learn.microsoft.com/en-us/graph/mcp-server/get-started) |
| Microsoft Sentinel (data exploration) | `https://sentinel.microsoft.com/mcp/data-exploration` | 401, Entra ID, no DCR | Needs a registered Entra app | Endpoint metadata |
| Microsoft Intune, Defender, Azure | none hosted found | n/a | No hosted server found; Azure MCP runs locally | n/a |
| Google Workspace (Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat, People) | `https://gmailmcp.googleapis.com/mcp/v1` and siblings | 200 to initialize, but sign-in needs a client | Each organization must create its own OAuth client in Google Cloud | [Google docs](https://developers.google.com/workspace/guides/configure-mcp-servers) |
| Kaseya (Autotask, Datto RMM, IT Glue) | none found | n/a | No official server; only community and broker servers | n/a |
| ConnectWise (PSA, Automate) | none found | n/a | No official server; only community and broker servers | n/a |
| NinjaOne | none found | n/a | No official server; only community and broker servers | n/a |
| N-able | `https://api.n-able.com/mcp-read-only` | 403 | Bearer API token only; vendor says DCR is planned | [N-able docs](https://developer.n-able.com/gql/docs/mcp.md) |
| SentinelOne | none hosted | n/a | Official `purple-mcp` is self-hosted with a console token | [GitHub](https://github.com/Sentinel-One/purple-mcp) |
| CrowdStrike | none hosted | n/a | Official `falcon-mcp` runs locally or self-hosted with API client credentials | [GitHub](https://github.com/CrowdStrike/falcon-mcp) |
| Bitdefender | none found | n/a | No official server found | n/a |
| Proofpoint | none found | n/a | No official data server; only community servers | n/a |
| Mimecast | none found | n/a | No official server; only community servers | n/a |
| Okta | none hosted | n/a | Official `okta-mcp-server` runs locally | [Okta blog](https://developer.okta.com/blog/2025/09/22/okta-mcp-server) |
| 1Password (SaaS Manager) | `https://mcp.1password.com/trelica/mcp` | 200 to initialize | Bearer token from client credentials; vendor says no DCR | [1Password support](https://support.1password.com/saas-manager-mcp-server/) |
| Bitwarden | none hosted | n/a | Official server is local only | n/a |
| Zoom | `https://mcp.zoom.us/mcp/zoom/streamable` | 401, no DCR | Needs a registered Zoom app | Endpoint metadata |
| Slack | `https://mcp.slack.com/mcp` | 401, no DCR | Needs a registered Slack app | Endpoint metadata |
| Box | `https://mcp.box.com` | 401, no DCR | Needs a registered Box app | Endpoint metadata |
| Figma | `https://mcp.figma.com/mcp` | 401, DCR listed | Registration only accepts an allowlist of client names; others get 403 | [Figma forum](https://forum.figma.com/suggest-a-feature-11/figma-s-approach-breaks-the-core-promise-of-mcp-52507) |
| Zendesk | `https://mcp.zendesk.com/mcp` | 401, CIMD only | No registration endpoint | Endpoint metadata |
| Freshworks (Freshdesk) | `https://mcp.freshdesk.com/mcp` | 401, no OAuth metadata | Bridge cannot find how to sign in | Endpoint metadata |
| Salesforce | none on a shared host | n/a | Hosted MCP is per org and needs an External Client App | n/a |
| Intuit QuickBooks | `https://mcp.quickbooks.intuit.com/mcp` | 403 | Refuses clients Intuit has not approved | Endpoint metadata |
| Intuit Mailchimp | `https://mcp.mailchimp.com/mcp` | host did not resolve | Earlier check: 403 to unknown clients; reachable through the Claude account | n/a |
| Xero | `https://mcp.xero.com/mcp` | 401, no DCR | Needs a registered Xero app | Endpoint metadata |
| Gusto | `https://mcp.api.gusto.com` | 200 to initialize, 401 on tools/list | Sign-in only starts after initialize, which the bridge does not handle. The documented Claude variant `https://mcp.api.gusto.com/anthropic` answers 401 with DCR; revisit if Gusto documents it for all clients | [Gusto docs](https://docs.gusto.com/app-integrations/docs/mcp) |
| Plaid | `https://api.dashboard.plaid.com/mcp/` | 401, DCR listed | Plaid documents a client credentials token for Production teams only | [Plaid docs](https://plaid.com/docs/resources/mcp/) |
| Docusign | `https://mcp.docusign.com/mcp` | 403 | Refuses unknown clients | Endpoint metadata |
| Shopify | `https://mcp.shopify.com/mcp` | 200, open MCP reply | Store sign-in happens inside the server's own tools, not through OAuth the bridge can run; store servers are per shop | Endpoint metadata |
| Twilio | `https://mcp.twilio.com/mcp` | 404 | No hosted server found | n/a |
| SendGrid | none found | n/a | No hosted server found | n/a |
| Bitbucket | `https://mcp.bitbucket.org/mcp` | 403 | No hosted server; Bitbucket is covered by the Atlassian server | n/a |
| PagerDuty | `https://mcp.pagerduty.com/mcp` | 401, no DCR | Needs a registered app | Endpoint metadata |
| Smartsheet | `https://mcp.smartsheet.com` | 401, no DCR | Needs a registered app | Endpoint metadata |
| MongoDB Atlas | `https://mcp.mongodb.com/mcp` | 401, CIMD only | No registration endpoint | Endpoint metadata |
| Snowflake, Databricks, Elastic, Pinecone | none on a shared host | n/a | Servers are per account, workspace, deployment or assistant | n/a |
| ElevenLabs | none hosted | n/a | Official server runs locally with an API key | n/a |
| Composio, Pipedream, Make, n8n, Truto, MCPBundles | n/a | n/a | Brokers and aggregators are never featured | n/a |

## Adding a vendor later

Run the same unauthenticated probe, confirm the endpoint is the vendor's own (its domain and the vendor's docs), add the entry to `shared/mcp-featured.ts`, add its icon with `scripts/build-mcp-icons.mjs` (see `public/mcp-icons/README.md`), and add a row here with the date.

## Suno verification, 2026-11-26

Official documentation: https://suno.com/mcp and https://help.suno.com/en/articles/14551425.
Endpoint: `https://api.suno.com/mcp`. Unauthenticated initialize returned 401
with protected-resource metadata. Its authorization-server metadata advertises
registration, authorization and token endpoints, with S256 support. No account
was connected and no authenticated tool call was tested. Suno documents browser
sign-in with a name and URL and charges usage against the person's Suno credits.

## Higgsfield verification, 2026-12-21

Endpoint: `https://mcp.higgsfield.ai/mcp`. An unauthenticated `initialize`
request returned 401 with a `WWW-Authenticate` header naming
`https://mcp.higgsfield.ai/.well-known/oauth-protected-resource/mcp`. That
document lists one authorization server, `https://higgsfield.ai/_clerk`, whose
metadata lists a `registration_endpoint`
(`https://higgsfield.ai/_clerk/oauth/register`), authorization and token
endpoints, and S256 code challenge support. The MCP host's own
authorization-server document lists a registration endpoint as well. No
account was connected, no client was registered, and no authenticated tool
call was tested.

## Looki verification, 2026-12-26

Endpoint: `https://open.looki.ai/mcp`. An unauthenticated `initialize` request
returned 401. Its protected-resource document names `https://open.looki.ai` as
the authorization server, whose metadata lists a `registration_endpoint`,
authorization and token endpoints, S256 code challenge support, and one scope,
`read`. No client was registered by this check. On the iPhone, it was checked
only this far, not up to its sign-in page.

## On the iPhone, 2026-12-24

Atomic for iPhone connects to Marketplace services by itself, with no Mac: Settings > Skills & tools > Add a service. It registers with the service directly and signs in through a page on the phone (`http://localhost:<port>/oauth/callback`), because about a third of the vendors refuse a `chibi://` return address.

The list is generated from `shared/mcp-featured.ts` with `pnpm gen:phone-connectors`. The exceptions and their reasons are in `shared/phone-connectors.ts`: Asana, Expensify, GitHub, Gong, HubSpot, Semgrep, Square and ZoomInfo. Each other service was checked up to its sign-in page with `ATOMIC_LIVE_CONNECTORS=1 swift test --filter PhoneConnectorLiveTests` in `ios/`. No account was signed in to. Socket now asks for a sign-in.

Tools a service marks as read-only run without asking. Everything else asks, with "Always allow" except for tools marked destructive and for finance and payment services.
