import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeServiceAccountEnv, installLoader, verifyServiceAccount } from "./onepassword-setup.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "op-setup-"));

test("writes the env file 0600 with the token and no echo in return value", () => {
  const home = tmp();
  const token = "ops_testtoken123";
  const out = writeServiceAccountEnv({ homeDir: home, token });
  assert.deepEqual(Object.keys(out), ["path"]);
  assert.equal(JSON.stringify(out).includes(token), false);
  const file = join(home, ".config", "atomic", "service-account.env");
  assert.equal(readFileSync(file, "utf8"), `OP_SERVICE_ACCOUNT_TOKEN=${token}\n`);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("trims whitespace from a pasted token", () => {
  const home = tmp();
  writeServiceAccountEnv({ homeDir: home, token: "  ops_abc\n" });
  const file = join(home, ".config", "atomic", "service-account.env");
  assert.equal(readFileSync(file, "utf8"), "OP_SERVICE_ACCOUNT_TOKEN=ops_abc\n");
});

test("rejects tokens without the ops_ prefix", () => {
  const home = tmp();
  assert.throws(() => writeServiceAccountEnv({ homeDir: home, token: "not-a-token" }), /service-account token/);
});

test("installs the loader once and never overwrites an existing one", () => {
  const home = tmp();
  const res = tmp();
  writeFileSync(join(res, "op-loader.sh"), "# loader v1\n");
  assert.equal(installLoader({ homeDir: home, resourcesDir: res }).status, "installed");
  const dest = join(home, ".config", "atomic", "op-loader.sh");
  assert.equal(readFileSync(dest, "utf8"), "# loader v1\n");
  writeFileSync(dest, "# user edited\n");
  assert.equal(installLoader({ homeDir: home, resourcesDir: res }).status, "exists");
  assert.equal(readFileSync(dest, "utf8"), "# user edited\n");
});

test("verify passes only for a service-account whoami", async () => {
  const ok = await verifyServiceAccount({ spawnFn: () => ({ status: 0, stdout: "URL: https://x.1password.com\nUser Type:         SERVICE_ACCOUNT\n", stderr: "" }) });
  assert.equal(ok.ok, true);
  const personal = await verifyServiceAccount({ spawnFn: () => ({ status: 0, stdout: "User Type:         HUMAN\n", stderr: "" }) });
  assert.equal(personal.ok, false);
  const failed = await verifyServiceAccount({ spawnFn: () => ({ status: 1, stdout: "", stderr: "boom" }) });
  assert.equal(failed.ok, false);
});

test("verify reports a failed spawn without signing in", async () => {
  const missing = await verifyServiceAccount({ spawnFn: async () => ({ error: new Error("spawn op ENOENT"), status: 1, stdout: "", stderr: "" }) });
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /could not sign in/);
});
