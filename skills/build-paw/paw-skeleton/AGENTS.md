# Agent rules for this PAW (Personal Artificial Workflows)

- If PAW is unfilled, run the build-paw interview first. When I share new lasting facts, offer to save them to the right PAW file.
- Layer order: organization, then department, then person.
- Closer layers win only where `paw.yaml` lists them under `overridable`.
- `me/personal/` is private. Company-scoped agents must not open it.
- Stop loading files when the token budget is spent. List remaining paths instead.
- No credentials, tokens, or customer PII in any PAW file.
- Log accepted updates in `me/CHANGELOG.md` with the date.
