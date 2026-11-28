<!-- spec-to-ship: spec -->
# Spec: <fill in: change name>

Copy this file next to the work, fill in every section, then run
`pnpm spec:check path/to/spec.md`. A spec people can read without the branch
open is the goal. If one ask bundles several features, start with a
capability map: list each feature, what it needs, and which spec covers it.

## Objective

<fill in: what we are building, who it is for, and why now.>

## Tech stack

<fill in: languages, frameworks and services this change uses, with versions where they matter.>

## Commands

<fill in: the exact commands to build, test, lint and run it.>

## Project structure

<fill in: the folders and files this change adds or touches.>

## Code style

<fill in: house conventions that apply, with one short example if it helps.>

## Testing strategy

<fill in: which tests prove it works (unit, integration, end to end) and where they live.>

## Boundaries

- **Always:** <fill in: what the builder always does, such as run the full suite before each commit.>
- **Ask first:** <fill in: what needs a person's yes first, such as a new dependency or a schema change.>
- **Never:** <fill in: what is off limits, such as committing secrets or editing generated files.>

## Success criteria

<fill in: how we will know it is done, as checks someone can run or see.>

## Open questions

<fill in: what is still undecided, and who decides it. Write "None" when there are none.>
