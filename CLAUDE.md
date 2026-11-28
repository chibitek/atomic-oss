# CLAUDE.md

## CI and credential rotation (Chibitek policy)

Source of truth: `chibitek/stiki` `docs/CI_AND_CREDENTIAL_ROTATION_POLICY.md`.

- **GitHub Actions is disabled org-wide, for good.** Local testing is the only gate. Before every push, run this repo's typecheck, lint, tests, build and any release or version check in your working copy, and list the commands and results in the PR test plan. Red Actions checks are expected: do not comment on them, re-run them, or edit workflows. Deploys that used to run in Actions do not run anymore; do not deploy from a personal CLI login to work around it.
- **Keys to rotate go to Erick as a CSV**, one row per credential, never with values, saved in this repo's handoff folder as `<YYYY-MM-DD>-key-rotation.csv` (cross-platform lists go in Stiki). Use the columns in the Stiki policy doc.
