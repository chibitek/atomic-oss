# Feature Extraction Methodology — Phase 2

The goal is not a summary. It is a **complete map of what the code can do**, compared against what it says it does.

The gap between those two is both a documentation finding and a security finding. Undisclosed capability is the more interesting direction, but claimed capability that does not exist matters too: it suggests the repository's real purpose differs from its stated one.

---

## Order of operations

Work from least trustworthy to most trustworthy:

1. **Documentation** — what the author claims
2. **Code** — what is actually implemented
3. **Tests** — what the author expects to be true
4. **History and comments** — what is planned, abandoned, or hidden

Documentation is marketing. Code is fact. Tests are the author's own belief about the code, which is often more precise than their prose.

---

## Source 1: Documentation

```
□ Every feature claim, heading, and bullet in the README
□ Usage examples — capabilities often appear in examples and nowhere else
□ Every configuration key documented; each is a feature
□ Documented API surface: endpoints, methods, events
□ CLI help text and flags
□ Screenshots and diagrams (they reveal UI surfaces prose omits)
□ CHANGELOG: shipped features, and dates
□ Badges: CI, coverage, registry, security scanning
```

Record each claim with its source location. You will check every one against the code.

---

## Source 2: Code structure

```
EXPORTS
□ Every exported function, class, method, constant
□ Public vs internal boundary — is it enforced or convention?

ROUTES AND HANDLERS
□ Every HTTP route, RPC method, GraphQL resolver
□ Every message handler, queue consumer, webhook receiver

CLI
□ Every subcommand, flag, positional argument
□ Hidden or undocumented flags — high value

CONFIGURATION
□ Every field in the config schema
□ Every environment variable read
□ Defaults, and what changes when they are altered
□ Config keys with no handler — see "hidden and planned" below

EVENTS
□ Emitters and listeners — the event surface is often undocumented

DATA
□ Every database table, collection, or model
□ Every file the code writes, and where
□ Every cache or persistence layer
```

For each item, record `file:line`. A feature map without source references cannot be verified by the reader.

---

## Source 3: Tests

Frequently the most accurate specification in the repository.

```
□ Test names — often describe behavior more precisely than the docs
□ Integration tests — reveal intended end-to-end workflows
□ Fixtures — reveal expected data shapes
□ Mocks and stubs — reveal every external system the code touches
□ Skipped or commented-out tests — reveal broken or deferred features
□ Test coverage gaps — which features are untested?
```

The mock list is especially valuable. If the tests mock an S3 client, the code talks to S3, whether or not the README mentions it.

---

## Source 4: Hidden and planned features

Most reviews stop before here. This section is the differentiator.

```
MARKERS
□ TODO, FIXME, HACK, XXX, NOTE, WIP
□ Commented-out code blocks — abandoned or deferred
□ Stub functions: NotImplementedError, "not implemented" throws, empty bodies
□ Feature flags and toggles, especially disabled ones
□ Dead code paths that look unfinished rather than obsolete

DOCUMENTED FUTURE
□ README sections: Coming soon, Planned, Roadmap, Future, WIP
□ CHANGELOG entries with unreleased or future dates
□ Issue and PR numbers referenced in comments (fetch if public)
□ Design docs, RFCs, or ADRs in the repository

STRUCTURAL TELLS
□ Version constants ahead of the shipped release
□ Database migrations with schema not yet used by code
□ Config options with no corresponding handler
□ API versioning scaffolding for a version not yet live
□ Interfaces or abstract classes with a single implementation
  (suggests more were planned)
□ Directory structure implying modules that do not exist yet
□ Dependencies present in the manifest but never imported
  — this one is also a security finding; ask why it is there
```

---

## The CLAIMED vs ACTUAL table

The central artifact of Phase 2.

```
| Claimed capability | Implemented | Evidence | Notes |
|--------------------|-------------|----------|-------|
| [from README]      | Yes/No/Partial | file:line | |

| Undisclosed capability | Evidence | Risk |
|------------------------|----------|------|
| [found in code]        | file:line | [why it matters] |
```

Classify each undisclosed capability:

- **Benign omission** — internal utility, no user-facing effect, no external reach
- **Notable** — the user would want to know; telemetry, caching, an update check
- **Concerning** — network, filesystem, or credential access not implied by the stated purpose

Anything in the third category feeds back into the Phase 1 threat assessment as a finding.

---

## Integration surface

Enumerate everything the code touches outside itself.

```
□ Every external API, with the endpoint and its purpose
□ Every database and datastore
□ Every queue, topic, or stream
□ Every filesystem path read or written, outside the working directory
□ Every environment variable consumed
□ Every credential or secret required, and precisely what for
□ Every protocol: HTTP, WebSocket, gRPC, raw TCP
□ Every data format crossing a boundary
```

The credential list is the one users care about most. For each secret: what needs it, what it can do, and what an attacker gains if the code is compromised.

---

## Output template

```
FEATURE MAP — [name] v[version]
Analyzed [date] at commit [sha]

SUMMARY
[Two or three sentences: what this actually is, in plain language.]

CLAIMED vs ACTUAL
[table]

CURRENT FEATURES
Core
  - [feature]: [one sentence] [file:line]
Supporting
  - [feature]: [one sentence] [file:line]
Undocumented
  - [feature]: [one sentence] [file:line] [classification]

PLANNED AND IN PROGRESS
Explicitly planned
  - [feature] [source]
Implied in progress
  - [feature] [evidence]
Abandoned or deferred
  - [feature] [evidence]

INTEGRATION SURFACE
External systems: [...]
Protocols:        [...]
Data formats:     [...]
Filesystem reach: [...]

CREDENTIALS REQUIRED
| Secret | Used by | Purpose | Exposure if compromised |

MATURITY ASSESSMENT
Test coverage:    [observed]
Error handling:   [observed]
Documentation:    [observed]
Maintenance:      [last commit, cadence, open issue count]
Production ready: [yes / no / with caveats — and which]
```
