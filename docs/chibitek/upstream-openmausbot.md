# Upstream changes from OpenMausBot

Author: Chibitek. Started 2026-12-24.

Atomic is a fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot).
A whole merge is not practical (904 conflicts), so changes are ported one commit
at a time with `git cherry-pick -x`, or adapted by hand when Atomic differs.
Nothing in upstream's `enterprise/` folder may be copied: it is not Apache-2.0.

Reviewed through: upstream v0.1.215 (2026-12-23).

## Paused: wanted, but would break something in Atomic as written

| Upstream commit | What it gives | What it needs first |
| --- | --- | --- |
| `4cb246acda` | Retries 429, 5xx and dropped connections for Mistral, MiniMax, Ollama Cloud and OpenAI-compatible engines | Up to three waits would hold back Atomic's silent failover. Retry once, only when no other engine can take the turn. |
| `e8a4418e4b` | Frees a handoff stuck behind a busy bot | It expires handoffs after two busy hours. Atomic must tell the person and keep the work, not drop it. |
| `c8cf56614d` | Smaller restore points on disk | It permanently deletes older restore points. Needs a retention period Erick has agreed to. |
| `0ce4ee5dee` | Keeps the Windows app open when an update installer cannot start | It patches a vendored updater. Port into Atomic's own updater and test on a Windows computer. |
| `40e518985c` | Compresses more replies to the phone | Needs upstream's compressed-reply helper for the managed address. |
| `166a81c0fd` | Frees a room whose question card outlived its turn | Built on upstream's persistent question cards. Check whether Atomic rooms can get stuck the same way. |
| `21871bc42b` | Marks attachment and research text as untrusted before a bot reads it | The two files it changes do not exist in Atomic. Apply the same marking to Atomic's own attachment and web results. |
| `6d663a6459` | Correct thread order after two sends fail together | Atomic orders threads another way. Reproduce the fault first. |
| `4d34b60d3c` | Rechecks the memory setting before saving a bot | Atomic has no per-bot memory switch yet. |
| `b6ecce163f` (second half) | Finds a thread by its translated title | Atomic does not translate default thread titles in the picker. |

## Larger features not in Atomic

Each needs its own design and pull request.

| Feature | Upstream commits to start from |
| --- | --- |
| Voice meetings with the bots in a room | `c04eaa96bc`, `0b187f4150` |

Show and tell (`4169e83f57`, `1afc4f6695`, `41c58db1d2`) is in, adapted: see [show-and-tell.md](show-and-tell.md).

Composio stays out of Atomic by decision, so upstream changes that depend on it are not candidates.
