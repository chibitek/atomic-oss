<!-- spec-to-ship: ship -->
# GO/NO-GO: <fill in: change name>

Fill this in before Ship. The reviewers' findings merge into one record and
one decision. Any open Critical finding means NO-GO. A record without a
rollback plan fails `pnpm spec:check`, whatever the decision.

## Change summary

<fill in: what ships, the PR, and the release ring it goes to.>

## Review findings

<fill in: the merged findings from code, security and test review, one labelled line each, or "None".>

## Checklist

- [ ] Spec and plan were approved, and the build matches them
- [ ] Typecheck, lint and the full test suite pass on the commit that ships
- [ ] Five-axis review is done with no open Critical or Required findings
- [ ] Security review covered any auth, data, payment or config change
- [ ] No secrets in the diff, the logs or the PR body
- [ ] Migrations can be reversed, or have a tested restore path
- [ ] Risky changes ship behind a flag or a staged rollout
- [ ] Rollback plan is written below and its steps were dry run
- [ ] An owner is watching for the first hour after ship

## Rollback plan

- Trigger: <fill in: the signal that means roll back, such as a new error type or a p95 jump.>
- Steps: <fill in: how to undo it, such as revert the merge, redeploy the previous release, or turn the flag off.>
- Owner: <fill in: who runs it.>

## First-hour checks

- [ ] Health endpoint returns 200
- [ ] No new error types in logs or error tracking
- [ ] No latency regression against the last release (p95)
- [ ] Critical user flow tested by hand on the live build
- [ ] Logs and metrics are flowing
- [ ] Rollback path confirmed with a dry run

## Decision

<fill in: GO or NO-GO, who decided, and when.>
