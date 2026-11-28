// Weekly check (.github/workflows/addon-updates.yml): for each bundled add-on
// (shared/addons.ts) whose upstream has published a newer release than the
// vetted copy Atomic ships, open one review issue, or update the one already
// open. It reads public release records and writes issues; it never
// downloads, installs or runs add-on code.
//
//   GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo node --experimental-strip-types scripts/addon-updates.ts
import { pathToFileURL } from "node:url";

import { ADDONS, isNewerVersion, type AddonDefinition } from "../shared/addons.ts";

const API = "https://api.github.com";
export const TITLE_PREFIX = "Add-on update available: ";

export interface Release { version: string; url: string }
export interface OpenIssue { number: number; title: string; body?: string | null }
export type IssuePlan =
  | { action: "none" }
  | { action: "create"; title: string; body: string }
  | { action: "update"; number: number; title: string; body: string };

/** What replacing the vetted copy means for each kind of add-on. */
const REPLACE_STEP: Record<AddonDefinition["kind"], (vendored: string) => string> = {
  plugin: (vendored) => `Replace \`${vendored}\` with the same file set from the new release, unmodified (see \`${vendored}/VENDORED.md\`).`,
  "command-filter": (vendored) => `Replace \`${vendored}/source\` with the new release's source, update \`${vendored}/VENDORED.json\`, rebuild with \`pnpm build:rtk\` and check it embeds no telemetry URL.`,
  skills: (vendored) => `Re-vet the changed skills and refresh \`${vendored}\` (for the UI library: update Chibitek's mirror, then \`node scripts/sync-ui-skills.mjs\`).`,
  "mcp-server": (vendored) => `Regenerate \`${vendored}/package-lock.json\` for the new exact version (every package pinned by integrity, no install scripts) and update \`npmIntegrity\` in \`shared/addons.ts\`.`,
  "skill-scanner": (vendored) => `Move the pinned commit in \`${vendored}\` to the new release after reviewing its lock file.`,
};

export function issueBody(addon: AddonDefinition, release: Release): string {
  return [
    `${addon.name} ${release.version} is out upstream (${release.url}). Atomic ships ${addon.version} (commit ${addon.commit}) from https://github.com/${addon.upstream}.`,
    "",
    "Atomic never installs add-on updates by itself. To ship this release:",
    "",
    "- [ ] Vet the release with a threat review (github-threat-recon): hooks, scripts, network calls, prompt injection in skills and instructions, install scripts.",
    `- [ ] ${REPLACE_STEP[addon.kind](addon.vendored)}`,
    `- [ ] Update \`version\` and \`commit\` for \`${addon.id}\` in \`shared/addons.ts\`, the \`NOTICE\` entry, and \`docs/chibitek/README.md\`.`,
    "- [ ] Run the version pin and delivery tests: `pnpm exec vitest run server/addons.test.ts server/addons.e2e.test.ts`.",
    "- [ ] Add a release note in `src/lib/release-notes.json`.",
  ].join("\n");
}

/** What to do for one add-on, given its latest release and the open issues. */
export function planIssue(addon: AddonDefinition, release: Release | null, open: readonly OpenIssue[]): IssuePlan {
  if (!release || !isNewerVersion(release.version, addon.version)) return { action: "none" };
  const title = `${TITLE_PREFIX}${addon.name} ${release.version}`;
  const body = issueBody(addon, release);
  const existing = open.find((issue) => issue.title.startsWith(`${TITLE_PREFIX}${addon.name} `));
  if (!existing) return { action: "create", title, body };
  if (existing.title === title && existing.body === body) return { action: "none" };
  return { action: "update", number: existing.number, title, body };
}

async function github(path: string, token: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  const response = await fetch(`${API}${path}`, {
    method: init.method ?? "GET",
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "atomic-addon-updates",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are required");
  const issues = (await github(`/repos/${repository}/issues?state=open&per_page=100`, token) as Array<OpenIssue & { pull_request?: unknown }>)
    .filter((issue) => !issue.pull_request && issue.title.startsWith(TITLE_PREFIX));
  for (const addon of ADDONS) {
    if (!addon.upstream) {
      console.log(`${addon.name}: Chibitek's own, no upstream release to check`);
      continue;
    }
    const latest = await github(`/repos/${addon.upstream}/releases/latest`, token) as { tag_name?: string; html_url?: string } | null;
    const release = latest?.tag_name && latest.html_url ? { version: latest.tag_name.replace(/^v/, ""), url: latest.html_url } : null;
    const plan = planIssue(addon, release, issues);
    if (plan.action === "create") {
      const created = await github(`/repos/${repository}/issues`, token, { method: "POST", body: { title: plan.title, body: plan.body } }) as { html_url: string };
      console.log(`${addon.name}: opened ${created.html_url}`);
    } else if (plan.action === "update") {
      await github(`/repos/${repository}/issues/${plan.number}`, token, { method: "PATCH", body: { title: plan.title, body: plan.body } });
      console.log(`${addon.name}: updated #${plan.number}`);
    } else {
      console.log(`${addon.name}: ${addon.version} is current${release ? ` (upstream ${release.version})` : ""}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
