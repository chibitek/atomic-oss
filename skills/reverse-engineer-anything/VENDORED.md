# Vendored skill

`SKILL.md` and `references/` are copied verbatim, unmodified, from the
`skills/reverse-engineer-anything/` folder of the npm package `rea-agents@7.2.0`
(github.com/morluto/rea, tag `rea-agents-7.2.0`, commit
b945c9c83362fc49e12082378d09f77b2a386544, MIT; license text beside this file as
`LICENSE-rea-agents.txt`, unchanged from 6.7.0). Updated from 6.7.0 on
2026-12-18 from the registry tarball, extracted with `npm pack --ignore-scripts`;
nothing from the package was run. First vendored on 2026-11-21.

Before copying, every file was read and scanned for secrets, tokens,
personal or machine-specific paths, hidden Unicode (bidi, zero-width and
Tags-block characters) and text addressed to an AI. Nothing was found, so
nothing was removed. The only commands in the text are the package's own
`npx -y rea-agents@7.2.0 ...` invocations. 7.2.0 adds three references:
`desktop-build.md`, `environments.md` (AgentEnv bundles) and `vb6-native-ocx.md`.

SHA-256 of the vendored files:

| File | SHA-256 |
| --- | --- |
| `SKILL.md` | `22f2654a418088aad6503ef32f30374fcb4965601dd7e94bf997579e33f3c88c` |
| `references/android-applications.md` | `faa7f9a4030e2398d3f0588acab7c9b32ae3d51c3f8c9c3a0df74b243530f4a7` |
| `references/connection-and-recovery.md` | `177364ebaa937be7831f0755df89d55b4abb3d3f6e616faca919b3e67006f7d3` |
| `references/desktop-build.md` | `cebc42b6e07a55d6b66bf245f5910802a339f28476768f3e783fe4326c97a0e3` |
| `references/environments.md` | `6743d75ca06653199b5e6263f9a3d6c7ffd5b4fd7f89b5c352b81f4c44cd3d17` |
| `references/evidence-workflows.md` | `82dec771daffc7190795d6e06e643ef275d2ac80d707f109d7f3c2473918b75c` |
| `references/javascript-applications.md` | `46e1ec451bb7d1a08c2d0607dd9d441914fcba540efe4ba8703c8e44f64811dd` |
| `references/native-and-artifacts.md` | `c4632d98357da58ebc19bb748fe7e1578537fbb3fe8dc98daec24726eef7f5a8` |
| `references/runtime-observation.md` | `f9a8638b02e7b59a446dd4d7849cb46989eccab027ec1753facd92c6c0dddae8` |
| `references/vb6-native-ocx.md` | `d8d91338d4324d1a38b304c39f101473c894318c57b9a5699a0fe5436e34137b` |

`manifest.json` is Atomic's. The skill needs no capability: it only tells a
bot how to use the REA tools when they are mounted. The REA MCP server itself
is seeded, switched off, by `electron/chibitek-defaults.mjs` as
`npx -y rea-agents@7.2.0 mcp` under the name `rea`. The Administrator switches
it on in Settings > Marketplace > MCP servers, where Atomic scans the pinned
package before it runs, and chooses which bots get it in each bot's Access
settings.

## Threat review of rea-agents@7.2.0 (2026-12-18)

Atomic's threat scan rates the package REVIEW (score 55/100): one high finding
(`install.sh`, a standalone curl-pipe installer that npm never runs) and eight
medium findings, all read in full: Java class names (`List<Instruction> ...
instructions`) in the bundled Ghidra bridge, and byte-order-mark strips
(`startsWith("\uFEFF#!")`) in two bundled CLI files. The tarball has no
preinstall, install, postinstall or prepare script. 6.7.0 scored 50/100 with the
same kinds of findings. The skill files alone scan clean (0/100). Verdict:
ACCEPTABLE RISK, pinned to this exact version. Bump the pin, re-scan and refresh
this note together.

## Earlier review of rea-agents@6.7.0 (2026-11-21)

REVIEW (score 50/100): one high finding (`install.sh`) and seven medium findings
(Ghidra bridge class names, a byte-order-mark strip, and the Windows native
helper `native/windows/build/rea-windows-x64.node`). No install scripts.
