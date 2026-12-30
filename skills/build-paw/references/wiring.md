# Pointing other AI tools at PAW (Personal Artificial Workflows)

One brain (the PAW folder), many doorways. Atomic's own bots already read PAW. This file is for
the other AI tools the person uses.

Replace `~/workspace/PAW` below with the person's PAW folder if it is somewhere else. On Windows
that is the `workspace\PAW` folder inside their home folder.

## Which kind of doorway

- The tool reads a settings file when it starts (command-line tools): give it a thin pointer file.
- The tool is a web or app chatbot that cannot read files: give the person a block to paste.

## Command-line tools

Atomic can write the Claude Code and Codex pointers itself, backing up any file already there.
Use that for those two. For the others, write the file only after the person approves the exact
file and location, or walk them through saving it.

| Tool | File | Folder |
|------|------|--------|
| Claude Code | `CLAUDE.md` | `~/.claude/` |
| Codex | `AGENTS.md` | `~/.codex/` |
| Gemini CLI | `GEMINI.md` | `~/.gemini/` |
| Hermes | `SOUL.md` | `~/.hermes/` |
| OpenClaw | `SOUL.md` | `~/.openclaw/workspace/` |

These folders move between versions. Check the tool's own documentation before naming a path.
If a file is already there, show the person what it holds and add the pointer to it; never
replace their file without a clear yes.

Cursor has no settings file of this kind: paste the pointer text into its User Rules setting.

OpenClaw's `AGENTS.md` is its operating manual, not an identity file. Leave it in place and add a
short note at the top that points to `SOUL.md` and the PAW folder.

### Thin pointer format

```markdown
# [CLAUDE/AGENTS/GEMINI/SOUL].md: [NAME] (pointer)

I'm [NAME], [ROLE]. [One line on who they are and their company.]

## Source of truth: read this first
My full context lives in my PAW (Personal Artificial Workflows) workspace. Read before non-trivial work:
- `~/workspace/PAW/CLAUDE.md`: the rules for using this workspace
- `~/workspace/PAW/CONTEXT.md`: what is in it and where
- `~/workspace/PAW/paw.yaml`: which files to load for which kind of job
- `~/workspace/PAW/me/about-me.md`: who I am and how I work
Never open `~/workspace/PAW/me/personal/` for company work.
In a project folder, that project's own instructions win for project detail.

## Non-negotiables (safety net; the full set is in `org/policies/`)
- [Up to 5 of their most important hard rules]
```

Why thin: the person edits PAW once and every tool picks it up next session. The few rules written
inline are a safety net for a moment when the tool cannot reach the folder.

## Web and app chatbots (paste-in)

ChatGPT, Claude.ai, the Gemini app, Perplexity. They cannot read files, so write paste blocks and
save them under `me/wiring/` (for example `me/wiring/for-chatgpt.md`):

- Tools with two boxes: box 1 is "what to know about me" (identity, company, key facts). Box 2 is
  "how to respond" (tone, hard rules, formatting). Keep each under about 1,500 characters.
- Tools with one box: one combined block.

A paste block carries only what the person is fine sharing with that company. Never include
anything from `me/personal/`, and never anything on the secrets list.

Tell the person plainly: these are copies, not live links. When a rule changes in PAW, they paste
the block again.

## A model called directly through an API

There is no settings file. The context goes into the system prompt of the app that calls the model.
