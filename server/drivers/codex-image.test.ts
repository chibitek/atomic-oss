import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { codexImage } from "./codex-image.ts";

const cli = fileURLToPath(new URL("../testing/fake-codex-app-server.ts", import.meta.url));
it("uses an ephemeral image session, disables unrelated tools, and reads inline image bytes only", async () => {
  const home = await mkdtemp(join(tmpdir(), "avatar-test-"));
  try {
    const dump = join(home, "calls.json");
    const image = await codexImage(cli, { ...process.env, HOME: home, CODEX_HOME: home,
      FAKE_CODEX_MODE: "image", FAKE_CODEX_DUMP: dump }, "a fictional teal owl", AbortSignal.timeout(10_000));
    expect(Buffer.from(image, "base64").subarray(1, 4).toString()).toBe("PNG");
    const seen = JSON.parse(await readFile(dump, "utf8"));
    expect(seen.argv).toContain("features.shell_tool=false");
    expect(seen.argv).toContain("features.apps=false");
    expect(seen.argv).not.toContain("a fictional teal owl");
    expect(seen.calls.find((call: { method: string }) => call.method === "thread/start").params)
      .toMatchObject({ ephemeral: true, approvalPolicy: "never", sandbox: "read-only" });
  } finally { await rm(home, { recursive: true, force: true }); }
});

it("rejects a text-only answer and aborts a session that never completes", async () => {
  const home = await mkdtemp(join(tmpdir(), "avatar-test-"));
  try {
    const env = { ...process.env, HOME: home, CODEX_HOME: home, FAKE_CODEX_MODE: "stream" };
    await expect(codexImage(cli, env, "owl", AbortSignal.timeout(10_000))).rejects.toThrow();
    await expect(codexImage(cli, { ...env, FAKE_CODEX_MODE: "hang" }, "owl", AbortSignal.timeout(200))).rejects.toThrow();
  } finally { await rm(home, { recursive: true, force: true }); }
});
