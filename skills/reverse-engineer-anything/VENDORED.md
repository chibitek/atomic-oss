# Vendored skill

`SKILL.md` and `references/` are copied verbatim, unmodified, from the
`skills/reverse-engineer-anything/` folder of the npm package `rea-agents@6.7.0`
(github.com/morluto/rea, MIT; license text beside this file as
`LICENSE-rea-agents.txt`). Vendored on 2026-11-21 from the registry tarball,
extracted with `npm pack --ignore-scripts`; nothing from the package was run.

Before copying, every file was read in full and scanned for secrets, tokens,
personal or machine-specific paths, URLs, hidden Unicode (bidi, zero-width and
Tags-block characters) and text addressed to an AI. Nothing was found, so
nothing was removed. The only commands in the text are the package's own
`npx -y rea-agents@6.7.0 ...` invocations.

SHA-256 of the vendored files:

| File | SHA-256 |
| --- | --- |
| `SKILL.md` | `fbcd39d6abe803cf7aa49c1880815bc8e22ba2af87a23681944f687bb7629eb1` |
| `references/android-applications.md` | `67a9237d76a5b736640c6404f5e1fe01d83369848142feb7e11d78f4a5e62732` |
| `references/connection-and-recovery.md` | `a33760c84ae100f6ffd27d666e515956c5014ac33a6ee2414807833ae666a2b1` |
| `references/evidence-workflows.md` | `2bdee98a843d018cf850c706111bb74c459ba8640da00799e9208122e4d5ab80` |
| `references/javascript-applications.md` | `aaa78502a3e95268f6269e75f373908045291fedf6ddd106001555ed06bb2bf6` |
| `references/native-and-artifacts.md` | `18b8828aec6476be03ca92bdb9506c47cc9ef8c1415c37d33e4af2f8c55cf8f9` |
| `references/runtime-observation.md` | `fea85e2005a8fd1c86a946eeede24c20e57592a1deb36576b45216e9854803c8` |

`manifest.json` is Atomic's. The skill needs no capability: it only tells a
bot how to use the REA tools when they are mounted. The REA MCP server itself
is seeded, switched off, by `electron/chibitek-defaults.mjs` as
`npx -y rea-agents@6.7.0 mcp` under the name `rea`. The Administrator switches
it on in Settings > Marketplace > MCP servers, where Atomic scans the pinned
package before it runs, and chooses which bots get it in each bot's Access
settings.

## Threat review of rea-agents@6.7.0 (2026-11-21)

Atomic's threat scan rates the package REVIEW (score 50/100): one high finding
(`install.sh`, a standalone curl-pipe installer that npm never runs) and seven
medium findings, all read in full (Java class names in the bundled Ghidra bridge
and a byte-order-mark strip in the CLI). The tarball has no preinstall, install
or postinstall script; `prepare` runs husky only inside a source checkout. The
two things the scan cannot vet are the Windows native helper
`native/windows/build/rea-windows-x64.node` and the optional downloads the server
can fetch at runtime when asked (Hopper, Ghidra bridge jars). Verdict:
ACCEPTABLE RISK, pinned to this exact version. Bump the pin, re-scan and refresh
this note together.
