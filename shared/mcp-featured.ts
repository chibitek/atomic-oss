export const MCP_REMOTE_PACKAGE = "mcp-remote@0.14.3";

// Featured services in Settings > Marketplace: official remote MCP
// endpoints run by the vendor itself. Each URL was checked on 2026-09-27 with
// an unauthenticated initialize request and answered 401 (OAuth required) or,
// for the open Cloudflare docs and Hugging Face servers, a real MCP reply.
// Dropbox and Granola were added on 2026-10-02 the same way (401 with OAuth
// metadata that offers client registration, which the sign-in bridge needs).
// On 2026-10-09 every entry was re-checked and the MSP, security and business
// vendors below the marker were added by the same method: an unauthenticated
// POST of an MCP initialize request (Accept: application/json,
// text/event-stream), then the WWW-Authenticate resource_metadata, the
// protected-resource document and the authorization server metadata, which
// must list a registration_endpoint. The open servers (Microsoft Learn, Exa,
// Socket, Squarespace Domains) answered a real MCP reply. Nothing was signed
// in to and no client was registered. That re-check found GitHub, Asana and
// HubSpot no longer list a registration_endpoint; they are kept and flagged
// in the vendor record (named below) rather than dropped silently.
// Vendors that answer 403 to an unknown client (QuickBooks, Mailchimp,
// Docusign, N-able today), that need a client app registered with them first
// (Gmail and the other Google Workspace servers, Microsoft 365, Slack, Zoom,
// Box, Xero, PagerDuty, Smartsheet), that only take an allowlist of clients
// (Figma) or that run no hosted server of their own (Kaseya, ConnectWise,
// NinjaOne, CrowdStrike, Okta) are not featured: Atomic could not sign in to
// them. Several are reachable through the person's Claude account instead
// (shared/claude-connectors.ts).
// Zapier is the one broker allowed here (Erick, 2026-10-09). Other brokers
// and aggregators (Pipedream, Make, n8n and the like) and community
// servers never belong in this list.
// Every vendor checked, featured or not, is recorded in
// docs/chibitek/marketplace-vendors.md.
// Icons live in public/mcp-icons/<id>.svg (see public/mcp-icons/README.md).

export type McpFeaturedCategory =
  | "chieos" | "msp" | "security" | "productivity" | "crm" | "finance" | "payments" | "design" | "data" | "dev";

/** Every category, in the order the Marketplace lists them. */
export const MCP_FEATURED_CATEGORIES: readonly McpFeaturedCategory[] = Object.freeze([
  "chieos", "msp", "security", "productivity", "crm", "finance", "payments", "design", "data", "dev",
]);

export interface McpFeaturedServer {
  id: string;
  name: string;
  /** One friendly line, shown under the name. English only, like brand names. */
  description: string;
  category: McpFeaturedCategory;
  url: string;
  /** Streamable HTTP unless the vendor only serves the older SSE transport. */
  transport: "http" | "sse";
  /** Other words a person might use for it, lowercase ("jira" for Atlassian). */
  aliases?: readonly string[];
}

export const MCP_FEATURED: readonly McpFeaturedServer[] = Object.freeze([
  // chieOS, the Chibitek suite. The list is chibitek/stiki
  // docs/SUITE_MCP_SERVER_CATALOG.md; Atomic's own chieOS sign-in signs every
  // one of them in (server/chibitek-mcp-credentials.ts), and each server
  // decides from that identity whether the person's plan includes it. Mochii
  // and Nexus keep the address existing installs already use.
  { id: "mochii", name: "Mochii", description: "Projects, tasks, comments, meetings and time off.", category: "chieos", url: "https://mochii-mcp.example.invalid/api/mcp", transport: "http" },
  { id: "nexus", name: "Nexus", description: "Your shared memory: notes, facts, files and action items.", category: "chieos", url: "https://api.nexus.example.invalid/mcp", transport: "http" },
  { id: "vision", name: "Vision", description: "Reports, dashboards, service levels and client satisfaction.", category: "chieos", url: "https://vision-mcp.example.invalid/mcp", transport: "http" },
  { id: "siem", name: "SIEM", description: "Security incidents, alerts, detections and findings.", category: "chieos", url: "https://siem-mcp.example.invalid/mcp", transport: "http", aliases: ["chibitek siem"] },
  { id: "biggie", name: "Biggie", description: "Search and summarize your inbox and check your calendar.", category: "chieos", url: "https://biggie-mcp.example.invalid/mcp", transport: "http", aliases: ["skippy"] },
  { id: "chibidocs", name: "ChibiDocs", description: "Agreements, quotes, presentations and signatures. Chibitek staff only for now.", category: "chieos", url: "https://chibidocs-mcp.example.invalid/mcp", transport: "http", aliases: ["chibi docs"] },
  { id: "beacon", name: "Beacon", description: "Devices, software, compliance and vulnerabilities.", category: "chieos", url: "https://beacon-mcp.example.invalid/mcp", transport: "http", aliases: ["fleet"] },
  { id: "kyc", name: "KYC", description: "Customers, contacts, leads, pipelines and tasks.", category: "chieos", url: "https://kyc-mcp.example.invalid/mcp", transport: "http" },
  { id: "workflow", name: "Workflower", description: "IT support tickets, agent runs, approvals and playbooks.", category: "chieos", url: "https://workflow-mcp.example.invalid/mcp", transport: "http", aliases: ["workflower"] },
  { id: "kira", name: "Kira", description: "Call logs, tickets, appointments and the knowledge base.", category: "chieos", url: "https://kira-mcp.example.invalid/mcp", transport: "http" },
  { id: "design", name: "Design", description: "Design projects, files, brand assets and templates.", category: "chieos", url: "https://design-mcp.example.invalid/mcp", transport: "http", aliases: ["chieos design"] },
  { id: "pulse", name: "Pulse", description: "SEO, search performance, content and campaigns. Chibitek staff only for now.", category: "chieos", url: "https://pulse-mcp.example.invalid/mcp", transport: "http" },
  { id: "stiki", name: "Stiki", description: "People, roles and access. For Administrators.", category: "chieos", url: "https://stiki-mcp.example.invalid/mcp", transport: "http" },
  { id: "suno", name: "Suno", description: "Create music and work with your Suno library. Uses your Suno credits.", category: "design", url: "https://api.suno.com/mcp", transport: "http", aliases: ["suno music"] },
  { id: "github", name: "GitHub", description: "Read code, issues and pull requests in your repositories.", category: "dev", url: "https://api.githubcopilot.com/mcp/", transport: "http" },
  { id: "notion", name: "Notion", description: "Search, read and write pages in your Notion workspace.", category: "productivity", url: "https://mcp.notion.com/mcp", transport: "http" },
  { id: "linear", name: "Linear", description: "Find, create and update Linear issues and projects.", category: "productivity", url: "https://mcp.linear.app/mcp", transport: "http" },
  { id: "atlassian", name: "Atlassian", description: "Work with Jira issues and Confluence pages.", category: "productivity", url: "https://mcp.atlassian.com/v2/mcp", transport: "http", aliases: ["jira", "confluence"] },
  { id: "asana", name: "Asana", description: "See and update tasks and projects in Asana.", category: "productivity", url: "https://mcp.asana.com/v2/mcp", transport: "http" },
  { id: "sentry", name: "Sentry", description: "Look into errors and issues from your Sentry projects.", category: "dev", url: "https://mcp.sentry.dev/mcp", transport: "http" },
  { id: "vercel", name: "Vercel", description: "Check deployments, logs and projects on Vercel.", category: "dev", url: "https://mcp.vercel.com", transport: "http" },
  { id: "supabase", name: "Supabase", description: "Manage Supabase projects, tables and edge functions.", category: "data", url: "https://mcp.supabase.com/mcp", transport: "http" },
  { id: "cloudflare", name: "Cloudflare Docs", description: "Search Cloudflare's developer documentation. No sign-in.", category: "dev", url: "https://docs.mcp.cloudflare.com/mcp", transport: "http" },
  { id: "huggingface", name: "Hugging Face", description: "Search models, datasets, Spaces and papers.", category: "data", url: "https://huggingface.co/mcp", transport: "http" },
  { id: "canva", name: "Canva", description: "Find, create and export Canva designs.", category: "design", url: "https://mcp.canva.com/mcp", transport: "http" },
  { id: "webflow", name: "Webflow", description: "Edit Webflow sites, pages and CMS content.", category: "design", url: "https://mcp.webflow.com/mcp", transport: "http" },
  { id: "hubspot", name: "HubSpot", description: "Look up contacts, companies and deals in HubSpot.", category: "data", url: "https://mcp.hubspot.com/", transport: "http" },
  { id: "stripe", name: "Stripe", description: "Look up customers, payments and invoices in Stripe.", category: "payments", url: "https://mcp.stripe.com", transport: "http" },
  { id: "paypal", name: "PayPal", description: "Work with PayPal invoices, orders and transactions.", category: "payments", url: "https://mcp.paypal.com/mcp", transport: "http" },
  { id: "dropbox", name: "Dropbox", description: "Search, organize and share files in your Dropbox.", category: "productivity", url: "https://mcp.dropbox.com/mcp", transport: "http" },
  { id: "granola", name: "Granola", description: "Search your Granola meeting notes and transcripts.", category: "productivity", url: "https://mcp.granola.ai/mcp", transport: "http", aliases: ["granola ai"] },
  { id: "square", name: "Square", description: "See Square payments, orders, catalog and customers.", category: "payments", url: "https://mcp.squareup.com/sse", transport: "sse" },
  // Added 2026-10-09 (method in the header comment).
  { id: "pax8", name: "Pax8", description: "Look up Pax8 products, subscriptions and client companies.", category: "msp", url: "https://mcp.pax8.com/v1/mcp", transport: "http", aliases: ["pax 8"] },
  { id: "huntress", name: "Huntress", description: "Review Huntress agents, incidents, signals and reports.", category: "security", url: "https://api.huntress.io/v1/mcp", transport: "http" },
  { id: "jumpcloud", name: "JumpCloud", description: "Look up JumpCloud users, devices and groups as an administrator.", category: "security", url: "https://mcp.jumpcloud.com/v1", transport: "http", aliases: ["jump cloud"] },
  { id: "vanta", name: "Vanta", description: "Check compliance tests, controls and vendor risk in Vanta.", category: "security", url: "https://mcp.vanta.com/mcp", transport: "http" },
  { id: "semgrep", name: "Semgrep", description: "Scan code for security issues with Semgrep.", category: "security", url: "https://mcp.semgrep.ai/mcp", transport: "http" },
  { id: "socket", name: "Socket", description: "Check open source packages for supply chain risk. No sign-in.", category: "security", url: "https://mcp.socket.dev/", transport: "http", aliases: ["socket.dev"] },
  { id: "zapier", name: "Zapier", description: "Run actions in the apps you have connected to your Zapier account.", category: "productivity", url: "https://mcp.zapier.com/api/v1/connect", transport: "http", aliases: ["zaps"] },
  { id: "monday", name: "monday.com", description: "See and update boards, items and updates in monday.com.", category: "productivity", url: "https://mcp.monday.com/mcp", transport: "http", aliases: ["monday"] },
  // Added 2026-12-26 (same method; record in the vendor doc).
  { id: "looki", name: "Looki", description: "Search the moments and memories your Looki wearable captured.", category: "productivity", url: "https://open.looki.ai/mcp", transport: "http", aliases: ["looki ai", "looki l1"] },
  { id: "clickup", name: "ClickUp", description: "Find, create and update ClickUp tasks and docs.", category: "productivity", url: "https://mcp.clickup.com/mcp", transport: "http", aliases: ["click up"] },
  { id: "calendly", name: "Calendly", description: "See Calendly event types, bookings and availability.", category: "productivity", url: "https://mcp.calendly.com", transport: "http" },
  { id: "fireflies", name: "Fireflies", description: "Search Fireflies meeting transcripts and summaries.", category: "productivity", url: "https://api.fireflies.ai/mcp", transport: "http", aliases: ["fireflies.ai"] },
  { id: "otter", name: "Otter", description: "Search Otter meeting notes and transcripts.", category: "productivity", url: "https://mcp.otter.ai/mcp", transport: "http", aliases: ["otter.ai", "otter ai"] },
  { id: "todoist", name: "Todoist", description: "Add, find and complete tasks in Todoist.", category: "productivity", url: "https://ai.todoist.net/mcp", transport: "http" },
  { id: "jotform", name: "Jotform", description: "Build Jotform forms and read their submissions.", category: "productivity", url: "https://mcp.jotform.com/", transport: "http" },
  { id: "egnyte", name: "Egnyte", description: "Search and read files stored in Egnyte.", category: "productivity", url: "https://mcp-server.egnyte.com/mcp", transport: "http" },
  { id: "intercom", name: "Intercom", description: "Search Intercom conversations, contacts and tickets.", category: "crm", url: "https://mcp.intercom.com/mcp", transport: "http" },
  { id: "pipedrive", name: "Pipedrive", description: "Work with deals, contacts and activities in Pipedrive.", category: "crm", url: "https://mcp.pipedrive.ai/mcp", transport: "http" },
  { id: "apollo", name: "Apollo.io", description: "Find and enrich people and companies in Apollo.", category: "crm", url: "https://mcp.apollo.io/mcp", transport: "http", aliases: ["apollo"] },
  { id: "attio", name: "Attio", description: "Look up and update records and lists in Attio.", category: "crm", url: "https://mcp.attio.com/mcp", transport: "http" },
  { id: "close", name: "Close", description: "Work with leads, contacts and opportunities in Close.", category: "crm", url: "https://mcp.close.com/mcp", transport: "http", aliases: ["close crm", "close.com"] },
  { id: "zoominfo", name: "ZoomInfo", description: "Search ZoomInfo company and contact data.", category: "crm", url: "https://mcp.zoominfo.com/mcp", transport: "http", aliases: ["zoom info"] },
  { id: "gong", name: "Gong", description: "Search Gong calls, deals and conversation insights.", category: "crm", url: "https://mcp.gong.io/mcp", transport: "http" },
  { id: "klaviyo", name: "Klaviyo", description: "See Klaviyo campaigns, flows, lists and results.", category: "crm", url: "https://mcp.klaviyo.com/mcp", transport: "http" },
  { id: "ramp", name: "Ramp", description: "Look up Ramp card transactions, bills and spend.", category: "finance", url: "https://mcp.ramp.com/mcp", transport: "http" },
  { id: "mercury", name: "Mercury", description: "See Mercury bank accounts, balances and transactions.", category: "finance", url: "https://mcp.mercury.com/mcp", transport: "http" },
  { id: "brex", name: "Brex", description: "See Brex expenses, cards and spend.", category: "finance", url: "https://api.brex.com/mcp", transport: "http" },
  { id: "expensify", name: "Expensify", description: "Work with Expensify expense reports and expenses.", category: "finance", url: "https://mcp.expensify.com/mcp/", transport: "http" },
  { id: "paddle", name: "Paddle", description: "Look up Paddle products, subscriptions and transactions.", category: "payments", url: "https://mcp.paddle.com/mcp", transport: "http" },
  { id: "miro", name: "Miro", description: "Read and create boards, diagrams and sticky notes in Miro.", category: "design", url: "https://mcp.miro.com/", transport: "http" },
  { id: "gamma", name: "Gamma", description: "Create presentations, documents and web pages with Gamma.", category: "design", url: "https://mcp.gamma.app/mcp", transport: "http" },
  { id: "wix", name: "Wix", description: "Manage Wix sites, content and business apps.", category: "design", url: "https://mcp.wix.com/mcp", transport: "http" },
  { id: "heygen", name: "HeyGen", description: "Create AI avatar videos with HeyGen.", category: "design", url: "https://mcp.heygen.com/mcp/v1/", transport: "http", aliases: ["hey gen"] },
  // Added 2026-12-21 (method in the header comment; record in the vendor doc).
  { id: "higgsfield", name: "Higgsfield", description: "Create AI videos and images with Higgsfield.", category: "design", url: "https://mcp.higgsfield.ai/mcp", transport: "http", aliases: ["higgsfield ai"] },
  { id: "squarespace", name: "Squarespace Domains", description: "Check which domain names are free to register. No sign-in.", category: "design", url: "https://mcp.squarespace.com/mcp", transport: "http", aliases: ["squarespace"] },
  { id: "airtable", name: "Airtable", description: "Read and update records in your Airtable bases.", category: "data", url: "https://mcp.airtable.com/mcp", transport: "http" },
  { id: "posthog", name: "PostHog", description: "Query product analytics, feature flags and errors in PostHog.", category: "data", url: "https://mcp.posthog.com/mcp", transport: "http", aliases: ["post hog"] },
  { id: "perplexity", name: "Perplexity", description: "Search the web with Perplexity and get cited answers.", category: "data", url: "https://api.perplexity.ai/mcp", transport: "http" },
  { id: "exa", name: "Exa", description: "Search the web and read pages with Exa. No sign-in.", category: "data", url: "https://mcp.exa.ai/mcp", transport: "http", aliases: ["exa search", "exa ai"] },
  { id: "tavily", name: "Tavily", description: "Search the web and pull content from pages with Tavily.", category: "data", url: "https://mcp.tavily.com/mcp/", transport: "http" },
  { id: "microsoft-learn", name: "Microsoft Learn", description: "Search Microsoft's official docs and code samples. No sign-in.", category: "dev", url: "https://learn.microsoft.com/api/mcp", transport: "http", aliases: ["microsoft docs", "azure docs", "intune docs", "ms learn"] },
  { id: "cloudflare-api", name: "Cloudflare", description: "Manage Cloudflare accounts, DNS, Workers and more.", category: "dev", url: "https://mcp.cloudflare.com/mcp", transport: "http", aliases: ["cloudflare api"] },
  { id: "gitlab", name: "GitLab", description: "Work with GitLab issues, merge requests and pipelines.", category: "dev", url: "https://gitlab.com/api/v4/mcp", transport: "http", aliases: ["git lab"] },
  { id: "netlify", name: "Netlify", description: "Deploy and manage Netlify sites and projects.", category: "dev", url: "https://netlify-mcp.netlify.app/mcp", transport: "http" },
  { id: "railway", name: "Railway", description: "Check Railway projects, deployments and logs.", category: "dev", url: "https://mcp.railway.com", transport: "http" },
  { id: "neon", name: "Neon", description: "Manage Neon Postgres projects, branches and queries.", category: "dev", url: "https://mcp.neon.tech/mcp", transport: "http", aliases: ["neon postgres"] },
  { id: "prisma", name: "Prisma", description: "Manage Prisma Postgres databases.", category: "dev", url: "https://mcp.prisma.io/mcp", transport: "http" },
  { id: "postman", name: "Postman", description: "Work with Postman collections, APIs and workspaces.", category: "dev", url: "https://mcp.postman.com/mcp", transport: "http" },
  { id: "datadog", name: "Datadog", description: "Search Datadog logs, metrics, monitors and incidents.", category: "dev", url: "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp", transport: "http" },
  { id: "grafana", name: "Grafana Cloud", description: "Query dashboards, metrics and logs in Grafana Cloud.", category: "dev", url: "https://mcp.grafana.com/mcp", transport: "http", aliases: ["grafana"] },
  { id: "honeycomb", name: "Honeycomb", description: "Query traces and events in Honeycomb.", category: "dev", url: "https://mcp.honeycomb.io/mcp", transport: "http" },
  { id: "buildkite", name: "Buildkite", description: "Check Buildkite pipelines, builds and jobs.", category: "dev", url: "https://mcp.buildkite.com/mcp", transport: "http" },
  { id: "sanity", name: "Sanity", description: "Query and edit content in Sanity.", category: "dev", url: "https://mcp.sanity.io", transport: "http" },
  { id: "resend", name: "Resend", description: "Send email and manage domains and audiences in Resend.", category: "dev", url: "https://mcp.resend.com/mcp", transport: "http" },
  { id: "stytch", name: "Stytch", description: "Manage Stytch projects and sign-in settings.", category: "dev", url: "https://mcp.stytch.dev/mcp", transport: "http" },
]);

export function featuredMcpServer(id: string): McpFeaturedServer | undefined {
  return MCP_FEATURED.find((server) => server.id === id);
}

/** Public path of a featured server's bundled icon. */
export function featuredMcpIcon(id: string): string {
  return `/mcp-icons/${id}.svg`;
}

/** The chieOS platforms, in the order the Marketplace lists them. */
export const CHIEOS_MCP_SERVERS: readonly McpFeaturedServer[] = Object.freeze(MCP_FEATURED.filter((server) => server.category === "chieos"));
