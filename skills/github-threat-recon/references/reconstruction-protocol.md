# Reconstruction Protocol — Phase 3

Transformation rules for rebuilding a codebase with security hardening, efficiency, and stability while preserving legitimate functionality.

---

## The gate

**Do not reconstruct code whose Phase 1 verdict is DO NOT INSTALL.**

Reconstructing malware produces polished, professionalized malware. The threat patterns get cleaned up, the code becomes more readable and more trustworthy-looking, and the backdoor survives because it was never the part flagged for removal.

If the user asks anyway:

1. State plainly what the code actually does.
2. Offer the alternative they usually want: **a clean implementation of the stated functionality, written from scratch**, using the Phase 2 feature map as the specification.

That path is safer, usually faster, and produces something they can actually maintain.

---

## Preserve, remove, decide

Before writing anything, sort every behavior into one of three buckets.

**Preserve** — legitimate functionality from the Phase 2 feature map, including undocumented-but-benign behavior. Removing something the user depends on without telling them is its own failure.

**Remove** — every Phase 1 finding, plus:

```
□ Install hooks not strictly required
□ Telemetry not disclosed to the user
□ Update checks that fetch and execute
□ Dead code and unfinished paths
□ Unused dependencies
□ Any behavior that surprised you during analysis
```

**Decide, with the user** — behavior that is legitimate but risky:

```
□ Broad filesystem access that the feature genuinely needs
□ Network calls that are real features but undocumented
□ Credential requirements that are necessary but overscoped
```

Do not silently drop these. List them and ask.

---

## Step 1: Security hardening

### Input validation

```
- Validate every external input against an explicit schema before use.
  External means: user input, network responses, file contents, environment
  variables, CLI arguments, and anything from a dependency.
- Never trust environment variables unvalidated. Type-check, range-check,
  and fail fast at startup on anything missing or malformed.
- Sanitize before logging. Credentials must never reach a log line.
- Validate file paths against an allowlist and resolve to absolute paths
  before use. Reject anything escaping the intended root.
- Parameterize every query. No string-built SQL, no shell string interpolation.
- Bound every input: max length, max depth, max array size, max file size.
```

### Authentication and authorization

```
- Replace hardcoded credentials with validated environment references.
- Rate limit every network-facing handler, with the limit configurable.
- Constant-time comparison for tokens, keys, signatures, and HMACs.
- Remove every authentication bypass found in Phase 1, and say so explicitly
  in the report.
- Verify authorization at the point of resource access, not only at the
  route boundary.
- Expire and rotate: no indefinite tokens.
```

### Dependencies

```
- Pin every dependency to an exact version. No ranges, no carets, no tildes.
- Replace deprecated or unmaintained packages with maintained alternatives,
  and note the substitution.
- Remove unused dependencies. Every one is attack surface.
- Add integrity hashes where the ecosystem supports them.
- Remove every install-time hook that is not strictly required. If one is
  required, document precisely why.
- Prefer standard library over a dependency for trivial functionality.
```

### Secrets

```
- Move every secret to an environment reference, validated at startup.
- Add .env.example with placeholder values only. Never a real value,
  never a real-looking value.
- Add .gitignore entries for every secret file pattern.
- Add a secret-scanning pre-commit configuration.
- Scrub secrets from error messages and stack traces.
- If the original committed a secret to history, say so in the report:
  it must be rotated, and removing it from the working tree is not enough.
```

### Output handling

```
- Encode output for its destination context: HTML, SQL, shell, JSON, log.
- Never reflect unvalidated input into a response.
- Set security headers on HTTP responses where applicable.
- Never expose internal stack traces, paths, or version detail to users.
```

---

## Step 2: Efficiency

Apply where it matters. Do not micro-optimize code that runs once at startup, and do not trade clarity for speed without a measured reason.

### Algorithmic

```
- Replace quadratic patterns with better algorithms where the input can grow.
  A nested loop over a fixed 5-element list is fine. Say so rather than
  rewriting it.
- Memoize expensive repeated computation, with an explicit TTL and bound.
- Replace blocking I/O with async where the runtime supports it and the
  call site allows it.
- Eliminate N+1 query patterns.
- Batch sequential API calls where the API supports batching.
- Stream large files rather than loading them into memory.
- Move work out of hot paths and request handlers.
```

### Resources

```
- Close every file handle, database connection, and socket. Use the
  language's scoped-cleanup construct rather than manual close.
- Pool database and HTTP connections, with configured limits.
- Set a timeout on every network operation. No indefinite waits, ever.
- Backoff with jitter on retry, with a maximum attempt count.
- Bound every queue, buffer, and cache.
- Release memory held by long-lived caches.
```

---

## Step 3: Stability

### Error handling

```
- Wrap every network call in typed error handling. Distinguish transient
  from permanent failures and respond differently.
- Give every file operation a graceful failure path.
- No unhandled promise rejections, no uncaught exceptions reaching the top.
- Log errors with context — operation, inputs (sanitized), state — not a
  bare message string.
- Never swallow an exception silently. If it is genuinely ignorable, say
  why in a comment.
- Fail fast at startup on missing or invalid configuration.
- Make partial failure explicit: if three of five items processed, the
  caller must be able to tell.
```

### Observability

```
- Structured logging, JSON, with consistent field names.
- Appropriate levels: debug for development, info for lifecycle,
  warn for recoverable, error for failure requiring attention.
- Log every external call and its outcome, sanitized.
- Health check endpoint for services, distinguishing liveness from readiness.
- Startup log stating version, configuration source, and enabled features.
```

### Maintainability

```
- Type annotations on every public interface.
- Document preconditions and postconditions for non-obvious functions.
- Input and output examples in comments for complex logic.
- Keep functions small enough to hold in mind.
- Name things for what they do, not how they do it.
```

---

## What not to do

```
✗ Do not change public API signatures without flagging it prominently.
✗ Do not "improve" behavior the user depends on without asking.
✗ Do not add dependencies to solve problems the standard library handles.
✗ Do not add a framework the original did not use.
✗ Do not rewrite in a different language unless explicitly asked.
✗ Do not remove functionality because it looks unnecessary — check Phase 2 first.
✗ Do not add telemetry, update checks, or network calls of your own.
✗ Do not leave a TODO in delivered code. Either do it or report it as
  out of scope.
```

---

## Verification before delivery

```
□ Every Phase 1 finding addressed — removed, replaced, or explicitly accepted
□ Every removal documented with its rationale
□ Every preserved feature from the Phase 2 map still present
□ Every behavioral difference from the original stated
□ Dependencies pinned exactly
□ No hardcoded secrets
□ Every network call has a timeout
□ Every resource is closed
□ No unhandled error paths
□ Public API changes flagged
□ The code actually runs — if it cannot be verified, say so plainly
```

---

## Output format

```
## Reconstruction Report — [name]

### Basis
Phase 1 verdict: [verdict]
Phase 2 feature map: [reference]
Reconstruction scope: [full rewrite | targeted hardening | specific modules]

### Changes
| Category | Count | Most significant |
|----------|-------|------------------|
| Security | | |
| Efficiency | | |
| Stability | | |
| Dependencies | | |

### Removed — threat related
- [file:line]: [what] — [threat it represented] — [Phase 1 finding ID]

### Removed — other
- [file:line]: [what] — [why]

### Security hardening
- [file:line]: [change] — [what it prevents]

### Efficiency
- [file:line]: [change] — [impact, measured or estimated, labeled as which]

### Stability
- [file:line]: [change] — [failure mode addressed]

### Dependency changes
| Package | Action | Reason |

### Behavioral differences from the original
- [anything the rebuild deliberately does NOT do]

### Not addressed
- [anything out of scope, and why]

### Verification status
[What was tested. What was not. Be specific — "untested" is an acceptable
answer and a far better one than an implied guarantee.]

--- RECONSTRUCTED CODE ---
```
