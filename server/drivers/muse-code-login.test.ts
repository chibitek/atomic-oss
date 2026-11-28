import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MuseLoginController, museDeviceLink, museDevicePrompt } from "./muse-code-login.ts";
import { museCredential, museCredentialPath } from "./muse-code.ts";

const dir = mkdtempSync(join(tmpdir(), "atomic-muse-login-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PROMPT = "Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=WXYZ-2345\nConfirm this code matches:\n  WXYZ-2345\n\nWaiting for approval…";

describe("reading muse login's device prompt", () => {
  it("passes on Meta's page and the code once both lines are whole", () => {
    expect(museDevicePrompt(PROMPT)).toEqual({ authorizationUrl: "https://auth.meta.com/oauth/device/?code=WXYZ-2345", userCode: "WXYZ-2345" });
    expect(museDevicePrompt("Open this page to sign in:\n  https://auth.meta.com/oauth/device/?code=WX")).toBeNull();
    expect(museDevicePrompt("Open this page:\n  https://auth.meta.com/oauth/device/\nEnter this code:\n  ABCD-EFGH\n"))
      .toEqual({ authorizationUrl: "https://auth.meta.com/oauth/device/", userCode: "ABCD-EFGH" });
  });

  it.each([
    "http://auth.meta.com/oauth/device/",
    "https://auth.meta.com.evil.test/oauth/device/",
    "https://evil.test/oauth/device/",
    "https://user@auth.meta.com/oauth/device/",
    "https://auth.meta.com/oauth/device/?code=WXYZ-2345&next=https://evil.test",
    "https://auth.meta.com/oauth/device/?code=OTHR-CODE",
    "https://auth.meta.com/oauth/device/#token",
    "https://auth.meta.com/login/",
  ])("never passes on another link: %s", (url) => {
    expect(museDeviceLink(url, "WXYZ-2345")).toBeNull();
    expect(museDevicePrompt(`Open this page to sign in:\n  ${url}\nConfirm this code matches:\n  WXYZ-2345\n`)).toBeNull();
  });
});

/** A stand-in `muse`: `login` prints the device prompt and, unless told to
 * fail, saves a Meta sign-in where the real CLI does; `logout` removes it. */
function fakeMuse(behaviour: "approve" | "deny" | "hang"): { cli: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(dir, "home-"));
  const config = join(home, ".config");
  mkdirSync(join(config, "muse"), { recursive: true });
  const cli = join(home, "muse");
  const store = join(config, "muse", "auth.json");
  writeFileSync(cli, `#!/bin/sh
case "$1" in
  login)
    printf '%s\\n' 'Open this page to sign in:' '  https://auth.meta.com/oauth/device/?code=WXYZ-2345' 'Confirm this code matches:' '  WXYZ-2345' '' >&2
    ${behaviour === "hang" ? "sleep 30" : "sleep 0.3"}
    ${behaviour === "deny" ? "echo 'muse: the sign-in request was denied' >&2; exit 1" : `printf '%s' '{"providers":{"meta":{"mechanism":"oauth","access_token":"fake-secret"}}}' > '${store}'`}
    exit 0 ;;
  logout) rm -f '${store}'; exit 0 ;;
esac
exit 2
`);
  chmodSync(cli, 0o755);
  return { cli, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: config } };
}

function controller(fake: { cli: string; env: NodeJS.ProcessEnv }, lifetimeMs?: number) {
  const store = () => museCredentialPath(fake.env);
  return new MuseLoginController({
    cli: fake.cli, environment: () => fake.env, credentialStore: store,
    signedIn: async () => museCredential(store()).signedIn, startupTimeoutMs: 5_000, ...(lifetimeMs ? { lifetimeMs } : {}),
  });
}

async function settled(login: MuseLoginController, flowId: string) {
  for (let i = 0; i < 100; i++) {
    const status = await login.get(flowId);
    if (status.phase !== "waiting") return status;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return login.get(flowId);
}

describe.skipIf(process.platform === "win32")("Sign in with Meta (muse login)", () => {
  it("shows Meta's page and code, then confirms the sign-in Muse Code saved", async () => {
    const fake = fakeMuse("approve");
    const login = controller(fake);
    const started = await login.start();
    expect(started).toMatchObject({ phase: "waiting", authorizationUrl: "https://auth.meta.com/oauth/device/?code=WXYZ-2345", userCode: "WXYZ-2345" });
    const done = await settled(login, started.flowId!);
    expect(done.phase).toBe("succeeded");
    expect(JSON.stringify(done)).not.toContain("fake-secret");
    // a second click never replaces a working sign-in
    expect(await login.start()).toMatchObject({ phase: "succeeded", flowId: null });
    await login.signOut();
    expect(existsSync(museCredentialPath(fake.env))).toBe(false);
    await login.dispose();
  });

  it("reports a declined sign-in in plain words", async () => {
    const login = controller(fakeMuse("deny"));
    const started = await login.start();
    const done = await settled(login, started.flowId!);
    expect(done).toMatchObject({ phase: "failed", message: "The Meta sign-in was declined. Start sign-in again to try another account." });
    await login.dispose();
  });

  it("cancels a waiting sign-in and stops muse login", async () => {
    const fake = fakeMuse("hang");
    const login = controller(fake);
    const started = await login.start();
    await expect(login.signOut()).rejects.toThrow(/Finish or cancel/);
    await login.cancel();
    expect(await login.get(started.flowId!)).toMatchObject({ phase: "cancelled" });
    expect(museCredential(museCredentialPath(fake.env)).signedIn).toBe(false);
    await login.dispose();
  });
});
