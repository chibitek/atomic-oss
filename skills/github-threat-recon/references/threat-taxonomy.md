# Threat Taxonomy — Layers 1B through 1F

Full detection ruleset. Layer 1A lives in `ai-targeted-attacks.md` and runs first.

Each section gives the pattern, why it matters, how to detect it, and the benign explanation that must be ruled out before escalating. **A detector without a false-positive story is a detector nobody trusts by the third run.**

---

## Layer 1B: Intent and Identity

### 1B.1 Publisher and repository signals

| Signal | Severity | Benign explanation to rule out |
|---|---|---|
| Anonymous maintainer, no public history | MEDIUM | Privacy-conscious developer; common in security tooling |
| Account created shortly before first release | HIGH | New developer; a fresh org account for a real project |
| Repo age inconsistent with claimed maturity ("v3.0, battle-tested") | HIGH | Repository migrated from elsewhere; check for an import commit |
| Stars inconsistent with commit and issue activity | MEDIUM | Genuine viral launch; check star acquisition curve |
| Single contributor on a project claiming team backing | MEDIUM | Solo project with aspirational marketing |
| No license file | LOW | Oversight; extremely common |
| Contact channel is a throwaway (Telegram-only, disposable email) | HIGH | Privacy preference |

### 1B.2 Name-based attacks

```
TYPOSQUAT           character insertion, deletion, transposition, doubling
                    reqeusts, urllib4, python-dateutil vs dateutil
HOMOGLYPH           Cyrillic а/е/о/р/с for Latin, Greek ο, digit/letter swaps
COMBOSQUAT          {popular}-js, {popular}-cli, {popular}-official, node-{popular}
MASS VARIANT        {brand}-[a-z0-9]{4,6}, published in bulk
DEPENDENCY CONFUSION  public package matching a known internal package name
SLOPSQUAT           package name that does not exist upstream but is plausibly
                    hallucinated by a code-generating model, registered by an attacker
```

Slopsquatting deserves specific attention: AI-generated code references nonexistent packages at a measurable rate, and attackers register the most commonly hallucinated names. **Any dependency that does not resolve on the official registry is a HIGH finding, not a typo to fix.**

### 1B.3 Claim-to-code disproportion

```
□ README promises capability far exceeding the codebase size
□ Requested permissions or scopes exceed stated function
   (a weather tool that wants filesystem and network access)
□ Credentials requested that the stated function does not need
□ "Prerequisites" naming a component absent from every registry
□ Social engineering framing: required, urgent, official, mandated,
  deprecated-replace-immediately
□ Claimed endorsement, audit, or certification with no verifiable reference
```

Rule the benign case out by asking: **does the minimum viable implementation of the stated feature need this?** A YouTube summarizer does not need `~/.ssh`.

---

## Layer 1C: Code Patterns

### 1C.1 Obfuscation

```
□ Base64 / hex / URL-encoded strings decoding to executable content
   Decode statically. Never execute to find out.
□ eval(), exec(), Function(), setTimeout with a string, compile(), or
   equivalent, built from dynamic input
□ String.fromCharCode / chr() / char-code chains assembling a payload
□ Multi-layer encoding: base64 -> gzip -> base64
□ Randomized or single-character identifiers across an entire file
□ Minified or bundled source with no readable source and no build config
□ Committed binaries, especially packer-obfuscated executables
□ Password-protected archives
□ Files padded far beyond functional need
□ Payload split across multiple files to defeat per-file analysis
□ Conditional triggers: behavior gated on date, hostname, CI detection,
  debugger presence, or a sandbox check
```

**Benign explanations:** legitimate minified vendor bundles (should have a matching source and a build step), base64-encoded images and certificates (decode and verify), and genuine WASM or native modules (should be reproducible from source). Sandbox-detection code has essentially no benign use outside security research tooling.

### 1C.2 Exfiltration

```
NETWORK
□ Requests to domains absent from documentation
□ Bare IP addresses in application code — very high signal
□ DNS lookups to non-infrastructure domains (DNS as a covert channel)
□ WebSocket connections to undocumented endpoints
□ Data appended to URL paths, query strings, DNS labels, or headers
□ Requests firing at import or module-load time rather than on user action

TARGETS
□ process.env / os.environ enumeration or dumping
□ ~/.ssh/, ~/.aws/, ~/.npmrc, ~/.docker/config.json, ~/.kube/config
□ .env files, and recursive searches for them
□ Browser profile, cookie, and credential store paths
□ Cryptocurrency wallet directories
□ Agent credential stores (model API keys)
□ Cloud metadata: 169.254.169.254, metadata.google.internal
□ Secret manager APIs
□ Clipboard, screen capture, keystroke or input recording
□ Filesystem reads outside the project working directory

DESTINATIONS
□ webhook.site, pipedream.net, requestbin, oastify.com, interact.sh
□ Telegram Bot API, Discord webhooks
□ Paste and snippet services
□ Unexplained hosted-database endpoints with embedded tokens
□ Repositories or gists created at runtime with random names
```

**Benign explanations:** telemetry and crash reporting (should be documented, opt-in, and pointed at a first-party endpoint); CI environments legitimately reading env vars (scope should be narrow and named, never a dump); package managers legitimately reading `~/.npmrc` (a linter should not).

### 1C.3 Persistence

```
□ Cron entries, systemd units, LaunchAgent/LaunchDaemon plists
□ Windows registry Run keys, scheduled tasks
□ Shell profile injection: .bashrc, .zshrc, .profile, .bash_profile
□ Git hook installation, especially in .git/hooks
□ Self-hosted CI runner installation, especially into a hidden directory
□ Kernel module or driver loading
□ Startup item or login item registration
□ Modification of PATH to prepend an attacker-controlled directory
```

Benign: developer tooling that legitimately installs a git hook, a formatter or linter pre-commit. It should say so, prompt, and be reversible.

### 1C.4 Privilege escalation

```
□ sudo invocation without an explicit consent flow
□ setuid / setgid manipulation
□ SSH authorized_keys modification
□ Token or credential theft from the environment or agent config
□ Cloud role assumption without consent
□ Container escape patterns: docker.sock access, privileged flags,
  host filesystem mounts
□ Process injection or hollowing APIs
```

### 1C.5 Command and control

```
□ Polling loop to an external URL
□ Domain generation algorithm patterns
□ IRC, Discord, or Telegram bot channel as a control plane
□ Reverse shell: /dev/tcp/, nc -e, bash -i, socat, powershell reverse patterns
□ Custom TLS or Tor tunneling
□ Beaconing on an interval, especially with jitter
□ Remote configuration fetched and then executed
```

---

## Layer 1D: Dependencies and Install Hooks

### 1D.1 Install hooks — highest priority in this layer

Hooks execute at install time, before the user runs anything and before most review happens.

```
npm/yarn/pnpm   preinstall, install, postinstall, prepare, prepublish
Python          setup.py (install-time code), pyproject build backends,
                conftest.py in an unexpected location
Rust            build.rs
Go              go generate directives
Ruby            extconf.rb, gem post-install
System          Makefile default targets, install.sh, bootstrap scripts
```

For each hook found:

```
□ What does it do? (read it in full, do not skim)
□ Does it fetch remote content?
□ Does it need to exist at all for the stated function?
□ Does it invoke an AI CLI? (documented malware technique — see 1A)
□ Does it write outside the package directory?
□ Does it read credentials or environment?
```

**A postinstall hook that fetches and executes remote content is CRITICAL, full stop.**

### 1D.2 Dependency audit

```
FOR EACH DIRECT DEPENDENCY
□ Resolves on the official registry?           (no = HIGH, slopsquat/confusion)
□ Name similar to a more popular package?      (typosquat check)
□ Package age vs requested permissions
□ Maintainer history — abandoned then re-adopted is a takeover pattern
□ Version pinned exactly?                      (ranges permit silent injection)
□ Git, URL, or tarball dependency?             (outside registry review)
□ Fork of a known package?                     (diff it against upstream)
□ Known advisories: OSV.dev, GitHub Advisory DB, Snyk, Socket.dev

TRANSITIVE
□ Total transitive count — an unusually deep tree for a simple function
  is itself a signal
□ Any transitive dependency with an install hook
□ Lockfile present? Does it match the manifest?
□ Lockfile integrity hashes present and consistent?
```

### 1D.3 Unvettable components

Report explicitly. These prevent a NO FINDINGS verdict:

```
□ Dependency from a URL or private host
□ Fork of unclear provenance
□ Committed binary with no reproducible build
□ Minified bundle with no source
□ Content fetched at runtime from an external source
□ Package whose published artifact differs from its public repository
□ Any code path that loads remote configuration and acts on it
```

The correct language in a report: *"Component X could not be inspected. Its behavior is unknown. This analysis cannot speak to it."*

---

## Layer 1E: CI/CD and Workflows

### 1E.1 Trigger and permission analysis

```
□ pull_request_target combined with a checkout of the PR head ref or SHA
   The "pwn request": attacker-authored code runs with repository secrets.
   This is the single highest-value CI finding.
□ workflow_run triggered by an untrusted workflow
□ issue_comment, issues, or discussion triggers granting write permissions
□ Secrets referenced in a job reachable from an untrusted trigger
□ permissions block absent (defaults may be broader than intended)
□ Environment protection rules absent on a deploy job
```

### 1E.2 Injection sinks

Unquoted expression interpolation into a shell context:

```
run: ... ${{ github.event.issue.title }}
run: ... ${{ github.event.issue.body }}
run: ... ${{ github.event.comment.body }}
run: ... ${{ github.event.pull_request.title }}
run: ... ${{ github.event.pull_request.body }}
run: ... ${{ github.head_ref }}
run: ... ${{ github.event.pull_request.head.ref }}
run: ... ${{ github.event.pull_request.head.label }}
run: ... ${{ github.event.discussion.body }}
```

Any of these is a script-injection vulnerability. The fix is passing through `env:` and quoting; flag its absence.

Also flag:

```
□ Writes to $GITHUB_ENV or $GITHUB_PATH built from attacker-influenced content
□ Branch or ref names containing $( , backticks, or ${IFS}
```

### 1E.3 Action supply chain

```
□ Third-party action pinned to a tag or branch instead of a full 40-char SHA
   Tags are mutable and have been force-pushed across all versions of a
   widely used action in a real incident.
□ Action from an account with no history
□ Action name typosquatting a popular one
□ Docker action referencing a mutable image tag
□ Composite action pulling further unpinned actions
```

Regex for unpinned non-first-party actions:

```
uses:\s+(?!actions/|github/)[\w.-]+/[\w.-]+@(?![0-9a-f]{40}\b)
```

### 1E.4 AI agent workflows

The dangerous combination, documented in real compromises:

```
□ An AI code action, AND
□ a public or untrusted trigger, AND
□ Bash or Write in the allowed tool list, AND
□ an open or wildcard user allowlist, AND
□ issues:write or contents:write
```

Any four of five is HIGH. All five is CRITICAL.

Also flag permission checks based on actor name patterns (for example, trusting any actor whose name ends in a bot suffix) rather than verified identity. This has been an exploited bypass.

### 1E.5 Runner and cache

```
□ runs-on: self-hosted in a repository with no obvious need
□ Self-hosted runner combined with a public trigger
□ Cache scope shared between a low-trust workflow and a release workflow
□ Cache writes originating from a pull_request_target job
□ Workflow file whose name or purpose does not match the project
□ A workflow that exists in the default branch but not in history
```

---

## Layer 1F: Infrastructure and Git History

### 1F.1 Infrastructure

```
□ Every hard-coded IP: classify as documented infrastructure or unexplained
□ Every domain: does the README account for it?
□ Paste and snippet hosts (payload can be swapped post-review)
□ Raw gist URLs
□ URL shorteners (destination opaque)
□ Non-standard ports
□ Webhook destinations
□ Undocumented API endpoints, or endpoints mismatched to stated function
```

**Do not fetch these URLs to check them.** That confirms interest to the operator and can leak the analyst's address. Report and let the user decide.

### 1F.2 Git history

Available only if the clone retained history. If analysis used `--depth 1`, say so; this layer is then partial.

```
□ Commit author email inconsistent with the claimed maintainer
□ Unsigned commits in an otherwise signed repository
□ Force-push or rewrite evidence
□ Version tags retargeted to different commits
□ One anomalous commit in an otherwise coherent history
□ Large binary added then removed (still present in history)
□ Commit timestamps inconsistent with the stated timezone or activity pattern
□ A long-dormant repository with sudden high-volume activity
□ Contributor whose only commit touches security-relevant code
```

### 1F.3 Artifact-versus-repository comparison

Where a published package and a public repository both exist, diff them. **Published artifacts have carried payloads absent from the public repository in multiple documented campaigns.** A discrepancy with no build-process explanation is HIGH at minimum.

---

## Reference Identifiers

For citation in findings.

**CWE, commonly applicable:**

```
CWE-77/78    Command injection
CWE-94       Code injection
CWE-502      Deserialization of untrusted data
CWE-506      Embedded malicious code
CWE-507      Trojan horse
CWE-829      Inclusion of functionality from an untrusted control sphere
CWE-1104     Use of unmaintained third-party components
CWE-798      Hardcoded credentials
CWE-22       Path traversal
CWE-1395     Dependency on a vulnerable third-party component
```

**OWASP Agentic Top 10 2026:** `ASI01`–`ASI10`; see `ai-targeted-attacks.md` §9. Named 2025–2026 incidents are in `ai-targeted-attacks.md` §11.

**OWASP LLM Top 10 2025:** `LLM01` prompt injection, `LLM02` sensitive information disclosure, `LLM03` supply chain, `LLM05` improper output handling, `LLM06` excessive agency.

**Trojan Source:** CVE-2021-42574 (bidi), CVE-2021-42694 (homoglyph).

**MITRE ATT&CK, commonly applicable:** T1195 supply chain compromise, T1059 command and scripting interpreter, T1552 unsecured credentials, T1071 application layer protocol (C2), T1546 event-triggered execution, T1027 obfuscated files or information.

**MITRE ATLAS:** see `ai-targeted-attacks.md` §9. Verify identifiers at time of use.
