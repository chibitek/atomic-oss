# LOCK 2026-10-07: Code first, not AI first

Owner: Erick Grau. Applies to Atomic and every Chibitek and Chibitek, Inc. build.

## Rule
- Always build features with deterministic code.
- Use AI to write the best and most secure code for the feature.
- Only call an LLM at runtime when coding routines cannot produce the same desired output.

## What this means in practice
- Settings, defaults, routing, shortcuts, checks, scoring, parsing, validation, and integrations are plain code with tests.
- If a feature could be a rule list, regex, lookup table, or algorithm, it is code.
- An LLM call at runtime needs a one-line reason in the PR explaining why code cannot do it.
- Example: the anti-slop checker is code (word and phrase lists, scoring). Only the optional rewrite pass uses a model, and never on client PII or PHI.

## Where it lives
- Shared memory LOCK (all agents).
- Atomic repo agent and contributor docs (added via the Atomic PR against Dev_Erick).
