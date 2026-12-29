# Approved goal continuity

Run from the repository root:

```sh
pnpm exec vitest run server/personal-goals.e2e.test.ts server/approval-grants.e2e.test.ts server/personal-goals.test.ts server/personal-goal-turn.test.ts server/system-prompt.test.ts server/approval-grants.test.ts
```

The goal fixture starts the real server on free loopback ports with a disposable
HOME and data directory and the repository fake engine. It verifies a two-turn
goal, restart/resume, and switching the conversation between engine instances.
The ordinary-task fixture also sends a release authorization followed by a status
question and checks that the next provider turn retains that authorization and
the instruction to continue delivery without another permission request.
Captured provider input must retain the objective, explicit limits and the
shared no-opt-in approval policy. Unit checks cover later revocation surviving
large intervening assistant output and explicit warnings when user history is
truncated. Approval-grant tests exercise the existing authorization boundaries.

This proves prompt delivery and runtime plumbing, not a live model's judgment
or a switch between different provider implementations. No live workspace,
credentials, deployments or user conversations are used. Fixture cleanup stops
its owned child and removes its disposable home.

## Ready PR delivery

The shared task policy instructs bots to merge every ready PR in the authorized
repository and task scope. It applies to ordinary chat and resumed goals. A
draft must be completed, reviewed and checked before merging; release locks,
branch protection and later user restrictions still apply. This is an agent
instruction, not a background GitHub auto-merge service. Verify actual merge
SHAs and required branch synchronization before reporting completion.

Regression coverage: `server/system-prompt.test.ts` checks saved and new bots;
`server/personal-goals.test.ts` checks resumed goals retain explicit no-merge
limits alongside the shared delivery instruction.
