<!-- spec-to-ship: review -->
# Review: <fill in: PR or change>

Review the tests first, then the code. Cover every axis, even when the
answer is "No findings". Label each finding with one severity: Critical,
Required, Nit, Optional or FYI. Ask how you know the tests prove the change,
not only that they pass. Check it with `pnpm spec:check path/to/review.md`.

## Summary

<fill in: what the change does and what you reviewed.>

## Correctness

<!-- Does it do what the spec says, including edge cases and failure paths? Do the tests prove it? -->

<fill in: findings or "No findings".>

## Readability

<!-- Can the next person follow it without the author in the room? Are names, structure and comments clear? -->

<fill in: findings or "No findings".>

## Architecture

<!-- Does it fit the existing design, keep boundaries clean and avoid new dependencies it does not need? -->

<fill in: findings or "No findings".>

## Security

<!-- Are input, auth, secrets, data access and logging handled safely? -->

<fill in: findings or "No findings".>

## Performance

<!-- Does it add slow paths, unbounded work or extra calls on a hot path? -->

<fill in: findings or "No findings".>

## Findings

<!-- One line per finding, labelled. Strike through or add "(resolved)" once fixed. -->

- Required: <fill in: example finding.>
- Nit: <fill in: example finding.>

## Verdict

<fill in: APPROVE, or REQUEST CHANGES. Any open Critical or Required finding means REQUEST CHANGES.>
