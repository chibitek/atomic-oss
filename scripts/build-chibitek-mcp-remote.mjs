// Build Atomic's pinned OAuth bridge as one dependency-free Node entry point.
//
// mcp-remote owns discovery, PKCE, token storage, refresh and MCP transport.
// This build-time transform changes only its localhost completion responses
// and lets a background start refuse to open a browser; exact-match guards
// make an upstream drift fail the build instead of silently shipping an
// unbranded or partially patched sign-in flow.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const entry = require.resolve("mcp-remote/dist/proxy.js");
const pageModule = join(root, "resources", "mcp-remote", "chibitek-oauth-page.js");
const outfile = join(root, "resources", "mcp-remote", "proxy.js");

const errorResponse = `res.status(400).send(\`Authorization failed: \${description}\n\nYou may close this window and return to the CLI.\`);`;
const successResponse = `res.send(\`\n      Authorization successful!\n      You may close this window and return to the CLI.\n      <script>\n        // If this is a non-interactive session (no manual approval step was required) then\n        // this should automatically close the window. If not, this will have no effect and\n        // the user will see the message above.\n        window.close();\n      </script>\n    \`);`;

// Background starts (a bot turn, a sweep, a tool-hint check) set
// ATOMIC_MCP_NO_BROWSER=1. Where upstream would open the browser for a fresh
// sign-in, the bridge then says so on stderr and exits 77 instead, so Atomic
// can back that one server off and offer Reconnect in Settings rather than
// open a new tab on every turn (server/mcp-remote-bridge.ts).
const openBrowserDeclaration = /async function openBrowser\((\w+)\) \{/g;
const noBrowserGuard = [
  'if (process.env.ATOMIC_MCP_NO_BROWSER === "1") {',
  '  process.stderr.write("ATOMIC_MCP_SIGN_IN_REQUIRED: this server needs a browser sign-in. Open Atomic Settings > Connected apps and select Reconnect.\\n");',
  "  process.exit(77);",
  "}",
].join("\n");

let callbackModulePatched = false;
let browserGuardPatched = false;
let stablePortPatched = false;

function guardBrowserLaunch(source) {
  const matches = [...source.matchAll(openBrowserDeclaration)];
  if (!matches.length) return source;
  if (matches.length > 1 || browserGuardPatched) throw new Error("More than one mcp-remote openBrowser matched");
  browserGuardPatched = true;
  return source.replace(openBrowserDeclaration, (declaration) => `${declaration}\n${noBrowserGuard}`);
}

const callbackPagePlugin = {
  name: "chibitek-oauth-page",
  setup(esbuild) {
    esbuild.onResolve({ filter: /^chibitek-oauth-page$/ }, () => ({ path: pageModule }));
    // Keep the registered redirect port stable. Upstream still follows a sibling
    // on that port; an unrelated listener must fail, not trigger re-registration.
    esbuild.onLoad({ filter: /[/\\]proxy\.js$/ }, (args) => {
      const source = readFileSync(args.path, "utf8");
      const declaration = "const strictPort = !!specifiedPort || !!staticOAuthClientInfo || !!clientMetadataUrl;";
      if (source.split(declaration).length !== 2) throw new Error("mcp-remote port coordination changed; review the stable-port transform");
      stablePortPatched = true;
      return { contents: source.replace(declaration, "const strictPort = true;"), loader: "js" };
    });
    esbuild.onLoad({ filter: /chunk-[A-Z0-9]+\.js$/ }, (args) => {
      let source = guardBrowserLaunch(readFileSync(args.path, "utf8"));
      if (!source.includes("Authorization successful!")) return { contents: source, loader: "js" };
      if (callbackModulePatched) throw new Error("More than one mcp-remote callback module matched");
      if (!source.includes(errorResponse) || !source.includes(successResponse)) {
        throw new Error("mcp-remote callback response changed; review the branded bridge transform");
      }
      source = `import { chibitekOAuthErrorPage, chibitekOAuthSuccessPage } from "chibitek-oauth-page";\n${source}`
        .replace(
          errorResponse,
          "res.status(400).send(chibitekOAuthErrorPage(process.env.CHIBITEK_MCP_BRAND, description));",
        )
        .replace(
          successResponse,
          "res.send(chibitekOAuthSuccessPage(process.env.CHIBITEK_MCP_BRAND));",
        );
      callbackModulePatched = true;
      return { contents: source, loader: "js" };
    });
  },
};

await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  legalComments: "none",
  banner: {
    js: '// Generated from mcp-remote@0.14.3 by scripts/build-chibitek-mcp-remote.mjs.\nimport { createRequire as __atomicCreateRequire } from "node:module";\nconst require = __atomicCreateRequire(import.meta.url);',
  },
  plugins: [callbackPagePlugin],
  logLevel: "info",
});

if (!callbackModulePatched) throw new Error("mcp-remote callback module was not found");
if (!browserGuardPatched) throw new Error("mcp-remote openBrowser was not found; review the no-browser guard");

if (!stablePortPatched) throw new Error("mcp-remote port coordination was not found");
