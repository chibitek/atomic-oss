// Skill picker regression, Atomic Engineering, 2026-10-24.
// Run: pnpm exec vitest run scripts/testing/skill-file-import-ui.e2e.test.ts
// Uses only the disposable renderer/server fixture, never the live app.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { waitForExit } from "../../server/testing/cleanup.ts";
import { runControlOmb } from "../control-omb.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TEXT = "---\nname: file-picker-check\ndescription: Check a selected file\n---\nRead the result before reporting success.\n";

it("imports a picked file in settings and keeps new-bot imports in the draft", async () => {
  let child: ChildProcess | undefined;
  try {
    let stdout = "", stderr = "";
    let info: { ui: string; url: string };
    const launcher = new URL("./control-omb-ui.ts", import.meta.url).href;
    const bootstrap = `import { launchUi } from ${JSON.stringify(launcher)};
      process.on('message', message => { if (message === 'stop') process.emit('SIGINT'); });
      try { await launchUi([]); } finally { process.disconnect(); }`;
    child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", bootstrap], {
      cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    child.stdout!.on("data", chunk => { stdout += String(chunk); });
    child.stderr!.on("data", chunk => { stderr += String(chunk); });
    await expect.poll(() => {
      if (child!.exitCode !== null) throw new Error(stderr);
      try { info = JSON.parse(stdout); return Boolean(info.ui); } catch { return false; }
    }, { timeout: 180_000, interval: 250 }).toBe(true);
    const ui = (verb: string, ...args: string[]) => runControlOmb(["ui", verb, "--ui", info.ui, ...args]) as Promise<{ result: unknown; snapshot: string }>;
    const evaluate = async (js: string) => (await ui("eval", "--js", js)).result;
    const snapshot = async () => (await ui("snapshot")).snapshot;
    const click = (name: string) => ui("click", "--name", name);
    // Feed the native input the FileList a picker returns; do not open a host dialog.
    const choose = (text: string, name = "SKILL.md") => evaluate(`(() => {
      const input = document.querySelector('input[type=file][aria-label="Choose a skill file"]');
      const transfer = new DataTransfer();
      transfer.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'text/markdown' }));
      input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true })); return true;
    })()`);
    await evaluate(`document.querySelector('button[aria-label^="Open "][aria-label$=" profile"]').click(); true`);
    await click("Skills");
    await expect.poll(snapshot).toContain("Choose a skill file");
    expect(await evaluate(`document.querySelector('input[aria-label="Import a skill from GitHub"]').checkVisibility()`)).toBe(false);
    expect(await evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'Import file').disabled`)).toBe(true);
    await choose(TEXT);
    await click("Import file");
    await expect.poll(snapshot, { timeout: 15_000 }).toContain("Imported 1 skill. Review and enable below.");
    await expect.poll(snapshot).toContain("Enable file-picker-check");
    await click("Enable file-picker-check");
    await expect.poll(snapshot).toContain("Review file-picker-check before enabling");
    await click("Cancel");
    await choose("not a skill");
    await click("Import file");
    await expect.poll(snapshot).toContain("frontmatter");
    await choose(TEXT.replaceAll("file-picker-check", "retry-check"));
    await click("Import file");
    await expect.poll(snapshot).toContain("Enable retry-check");
    await choose(TEXT, "skill.zip");
    await click("Import file");
    await expect.poll(snapshot).toContain("Choose a non-empty Markdown");
    await ui("press", "--keys", "Escape");
    await ui("press", "--keys", "Control+n");
    await expect.poll(snapshot).toContain("Who can see it");
    await click("Skills");
    // The draft's sections render only once /api/bot-defaults has answered;
    // the visibility row above shows before that. Wait for the picker, as the
    // settings half does, instead of racing the load.
    await expect.poll(snapshot, { timeout: 30_000 }).toContain("Choose a skill file");
    await choose(TEXT.replaceAll("file-picker-check", "draft-file-check"));
    await click("Import file");
    await expect.poll(snapshot).toContain("Enable draft-file-check");
    const bots = await fetch(`${info!.url}/api/bots`).then(response => response.json()) as { bots: Array<{ id: string }> };
    for (const bot of bots.bots) {
      const result = await fetch(`${info!.url}/api/bots/${bot.id}/skills`).then(response => response.json()) as { skills: Array<{ name: string }> };
      expect(result.skills.some(skill => skill.name === "draft-file-check")).toBe(false);
    }
    await ui("press", "--keys", "Escape");
  } finally {
    if (child?.connected) child.send("stop");
    await waitForExit(child, { graceMs: 30_000 });
  }
}, 240_000);
