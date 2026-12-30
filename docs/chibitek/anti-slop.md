# Anti-slop writing

A check and a rewrite pass for public and client-facing copy, so it reads like
a person wrote it. Status: house process for Atomic and Chibitek client copy,
updated 2026-10-07. The checker is code in this repo and runs in CI. Optional
internal write-up in the PAW (Personal Artificial Workflows) workspace:
`content-creator/docs/anti-slop-writing-pass-2026-10-06.md`.

The word and phrase lists build on
[SlopMonster](https://github.com/ItsssssJack/SlopMonster) by Jack Roberts
(MIT License). The checker, the em dash rule and the rewrite pass are our own
code. See [NOTICE](../../NOTICE).

## When it applies

Use this pass on anything a client or the public will read: README blurbs,
release notes meant for people outside Engineering, sales or support emails,
landing copy and announcements. Internal engineering notes can stay terse.

## The pass

1. **Draft**: get the facts down. AI help is fine here.
2. **Check**: run `pnpm copy:check path/to/copy.md`. It runs offline and
   never sends text anywhere.
3. **Rewrite**: fix what the checker found. Prefer short sentences and
   concrete nouns, and match the plain voice of nearby Atomic docs. The
   optional cross-model pass below can help with public copy only.
4. **Human eyes**: a person reads the final text before it is sent or merged
   as public copy. A clean check is not the same as good writing.

## What the checker flags

| Rule | Severity | Example of what it catches |
|---|---|---|
| `em-dash` | error | Any em dash, anywhere, including code and quoted passages (house rule) |
| `vocabulary` | error | Hype words and their forms, such as `leverage`, `seamless`, `robust`, `cutting-edge` |
| `phrase` | error | Stock phrases, such as `in today's`, `look no further`, `deep dive` |
| `construction` | error | Stock sentence shapes, such as `not just X, but Y`, `whether you're X or Y`, `that's where X comes in`, `The result?` |
| `invented-proof` | error | A number claim with no source in its sentence, such as `10,000 customers` or `3x faster` |
| `needs-number` | error | A `[needs number]` placeholder nobody has filled in yet |
| `rule-of-three` | warning | Adjective triplets like `faster, smarter, and better`, and three-beat fragments |
| `stacked-hedges` | warning | Two hedges in one sentence, such as `might possibly` |
| `cadence-*` | warning | Two or more semicolons in a sentence, four or more hyphenated compounds, more than one exclamation mark in a paragraph, a spaced double hyphen used as a pause |

Code blocks, inline code, link targets, HTML tags and comments are skipped for
every rule except the em dash rule. To quote a passage that breaks the rules
on purpose, wrap it in `<!-- copy-gate: off -->` and `<!-- copy-gate: on -->`.

Never invent a number. When a claim needs one you do not have, write
`[needs number]` in its place. `pnpm copy:check --mark-proof file.md` prints
the file with `[needs number]` after every unsourced claim (add `--write` to
save it). A claim counts as sourced when its sentence has a link, a citation
like `[1]`, or `according to`.

## The copy gate in CI

`pnpm lint` runs `pnpm copy:check --strict`, so the CI "typecheck + lint"
job and the pre-push hook fail on errors and warnings alike. The vitest suite
checks the same pages again. The gate covers the pages listed in
`COPY_GATE_PATHS` (`server/anti-slop/copy-gate.ts`): this page, the Spec to
Ship page and templates, and `AGENTS.md`. Add a page to the list once it
passes. Test fixtures and the lists themselves are never checked.

## Optional cross-model rewrite pass

The one part of this feature that calls a model. It is off by default: turn
it on per call with `enabled: true`, or for the process with
`ATOMIC_REWRITE_PASS=1`. Code in `server/anti-slop/rewrite-pass.ts` runs
before and after the call:

- **Refuses client, PII and PHI** before any call: text tagged `client`,
  `pii` or `phi` (by the caller, in front matter, in a comment, or as
  `[PHI]`), and text that holds an email address, phone number, SSN, medical
  record number, date of birth or card number.
- **Different provider family**: the caller names the engine and model that
  drafted the text. An editor from the same family (Claude after Claude, GPT
  after GPT) is refused, and so is any model whose family code cannot tell.
- **Three-pass edit prompt**: purpose and flow, then wording and patterns,
  then context and accuracy. The rules forbid new facts, numbers or links,
  keep Markdown and code as written, and keep the author's voice.
- **Checks the answer**: an edit with a new link, a new number or changed
  code is thrown away, and the original is kept.

There is no app setting for it yet. A caller passes the drafting model and an
engine with a one-shot text call.

## Where it lives

- This file: Atomic-facing summary.
- Code: `server/anti-slop/` (`checker.ts`, `lists.ts`, `copy-gate.ts`,
  `rewrite-pass.ts`, `cli.ts`).
- PAW (optional): `content-creator/docs/anti-slop-writing-pass-2026-10-06.md`
  for the fuller Content Creator notes.
