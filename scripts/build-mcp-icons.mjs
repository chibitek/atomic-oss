// Regenerate public/mcp-icons/<id>.svg, the brand tiles on the Plugins
// Marketplace's featured grid (shared/mcp-featured.ts).
//
//   node scripts/build-mcp-icons.mjs <path to an unpacked simple-icons package>
//
// Get the package with `npm pack simple-icons@16.33.0 && tar xzf simple-icons-*.tgz`
// (it unpacks to ./package). simple-icons is CC0: each glyph is drawn in white
// (or near-black on a light brand color) on a rounded tile of the brand's own
// color, so every mark reads on both the light and dark themes. A brand that
// simple-icons does not carry gets a plain letter tile in its color instead.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public", "mcp-icons");

/** featured id -> simple-icons slug */
const SIMPLE_ICONS = {
  github: "github",
  notion: "notion",
  linear: "linear",
  atlassian: "atlassian",
  asana: "asana",
  sentry: "sentry",
  vercel: "vercel",
  supabase: "supabase",
  cloudflare: "cloudflare",
  huggingface: "huggingface",
  webflow: "webflow",
  hubspot: "hubspot",
  stripe: "stripe",
  paypal: "paypal",
  square: "square",
  dropbox: "dropbox",
  socket: "socket",
  zapier: "zapier",
  clickup: "clickup",
  calendly: "calendly",
  todoist: "todoist",
  egnyte: "egnyte",
  intercom: "intercom",
  brex: "brex",
  expensify: "expensify",
  paddle: "paddle",
  miro: "miro",
  wix: "wix",
  squarespace: "squarespace",
  airtable: "airtable",
  posthog: "posthog",
  perplexity: "perplexity",
  "cloudflare-api": "cloudflare",
  gitlab: "gitlab",
  netlify: "netlify",
  railway: "railway",
  neon: "neon",
  prisma: "prisma",
  postman: "postman",
  datadog: "datadog",
  grafana: "grafana",
  buildkite: "buildkite",
  sanity: "sanity",
  resend: "resend",
};

/** featured id -> [letter, brand color] for brands simple-icons lacks */
const LETTER_TILES = {
  // chieOS apps, in the suite's own colors (chibitek/stiki suite/catalog.ts)
  mochii: ["M", "2DD4BF"],
  nexus: ["N", "818CF8"],
  vision: ["V", "0EA5E9"],
  siem: ["S", "7C3AED"],
  biggie: ["B", "EAB308"],
  chibidocs: ["C", "1A6EDB"],
  beacon: ["B", "2563EB"],
  kyc: ["K", "0F766E"],
  workflow: ["W", "F7BFDC"],
  kira: ["K", "EC4899"],
  design: ["D", "14B8A6"],
  pulse: ["P", "E11D48"],
  stiki: ["S", "F2A900"],
  suno: ["S", "111111"],
  canva: ["C", "00C4CC"],
  granola: ["G", "3B7A57"],
  pax8: ["P", "1B365D"],
  huntress: ["H", "1F2A44"],
  jumpcloud: ["J", "00A99D"],
  vanta: ["V", "3D2C8D"],
  semgrep: ["S", "2BB673"],
  monday: ["M", "6161FF"],
  fireflies: ["F", "7B3FE4"],
  otter: ["O", "3C6DF0"],
  jotform: ["J", "FF6100"],
  pipedrive: ["P", "017737"],
  apollo: ["A", "FFD600"],
  attio: ["A", "1A1A1A"],
  close: ["C", "3F51F5"],
  zoominfo: ["Z", "DA291C"],
  gong: ["G", "8039DF"],
  klaviyo: ["K", "232426"],
  ramp: ["R", "E4F222"],
  mercury: ["M", "1E1E2A"],
  gamma: ["G", "6B4EFF"],
  heygen: ["H", "7559FF"],
  higgsfield: ["H", "030304"],
  looki: ["L", "1A1A1A"],
  exa: ["E", "1F40ED"],
  tavily: ["T", "468BFF"],
  "microsoft-learn": ["M", "0078D4"],
  honeycomb: ["H", "F7A600"],
  stytch: ["S", "19303D"],
};

function luminance(hex) {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ink = (hex) => (luminance(hex) > 0.4 ? "#1A1A1A" : "#FFFFFF");

function tile(hex, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" rx="11" fill="#${hex}"/>${body}</svg>\n`;
}

const source = process.argv[2];
if (!source) {
  console.error("usage: node scripts/build-mcp-icons.mjs <path to an unpacked simple-icons package>");
  process.exit(1);
}
const data = JSON.parse(readFileSync(join(source, "data", "simple-icons.json"), "utf8"));
const icons = Array.isArray(data) ? data : data.icons;
const version = JSON.parse(readFileSync(join(source, "package.json"), "utf8")).version;

mkdirSync(outDir, { recursive: true });
for (const [id, slug] of Object.entries(SIMPLE_ICONS)) {
  const meta = icons.find((icon) => icon.slug === slug);
  if (!meta) throw new Error(`simple-icons ${version} has no "${slug}"`);
  const svg = readFileSync(join(source, "icons", `${slug}.svg`), "utf8");
  const path = /<path d="([^"]+)"/.exec(svg)?.[1];
  if (!path) throw new Error(`no path in ${slug}.svg`);
  // 24-unit glyph centred on the 48-unit tile at 26 units wide.
  const body = `<g transform="translate(11 11) scale(1.0833)"><path fill="${ink(meta.hex)}" d="${path}"/></g>`;
  writeFileSync(join(outDir, `${id}.svg`), tile(meta.hex, body));
}
for (const [id, [letter, hex]] of Object.entries(LETTER_TILES)) {
  const body = `<text x="24" y="31.5" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif" font-size="22" font-weight="700" fill="${ink(hex)}">${letter}</text>`;
  writeFileSync(join(outDir, `${id}.svg`), tile(hex, body));
}
console.log(`wrote ${Object.keys(SIMPLE_ICONS).length + Object.keys(LETTER_TILES).length} icons from simple-icons ${version} to ${outDir}`);
