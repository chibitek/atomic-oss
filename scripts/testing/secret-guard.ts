// Run a test command with a credential-free environment, redact any
// credential that still reaches its output, and fail the run if one did.
//
//   node --experimental-strip-types scripts/testing/secret-guard.ts -- pnpm exec vitest run
//
// The child gets the parent's environment minus every credential-shaped
// variable (server/testing/hermetic-env.ts), so neither vitest nor anything it
// spawns can read the developer's real keys. Its stdout and stderr are piped
// through here line by line: a known credential shape, or the literal value of
// any credential variable this process was started with, is replaced by
// [REDACTED] before it is printed, and the run exits non-zero naming only the
// kind of credential, never the value.
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

import { findSecrets, redactSecrets, sanitizeTestEnv, secretValues, type SecretFinding } from "../../server/testing/hermetic-env.ts";

const separator = process.argv.indexOf("--");
const command = separator === -1 ? [] : process.argv.slice(separator + 1);
if (command.length === 0) {
  process.stderr.write("usage: secret-guard.ts -- <command> [args...]\n");
  process.exit(2);
}

// The literal values to watch for are read before the environment is cleaned:
// they are exactly what a leak would print.
const known = secretValues(process.env);
const env = { ...process.env };
sanitizeTestEnv(env);

const findings: SecretFinding[] = [];

function pipe(from: Readable, to: Writable): Promise<void> {
  let pending = "";
  const emit = (text: string) => {
    findings.push(...findSecrets(text, known));
    to.write(redactSecrets(text, known));
  };
  from.setEncoding("utf8");
  from.on("data", (chunk: string) => {
    pending += chunk;
    const end = pending.lastIndexOf("\n");
    if (end === -1) return;
    emit(pending.slice(0, end + 1));
    pending = pending.slice(end + 1);
  });
  return new Promise((resolve) => {
    from.on("end", () => {
      if (pending) emit(pending);
      resolve();
    });
  });
}

const child = spawn(command[0], command.slice(1), {
  env,
  stdio: ["inherit", "pipe", "pipe"],
  // pnpm and npx are .cmd shims on Windows
  shell: process.platform === "win32",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));

const piped = Promise.all([pipe(child.stdout!, process.stdout), pipe(child.stderr!, process.stderr)]);
const code = await new Promise<number>((resolve) => {
  child.on("error", (error) => {
    process.stderr.write(`secret-guard: could not start ${command[0]}: ${error.message}\n`);
    resolve(1);
  });
  child.on("close", (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
});
await piped;

if (findings.length > 0) {
  process.stderr.write(
    `\nsecret-guard: FAILED. ${findings.length} credential(s) appeared in test output and were redacted above:\n` +
      findings.map((finding) => `  - ${finding.name} ${finding.hint}`).join("\n") +
      "\nA test is reading or printing a real credential. Make it hermetic (server/testing/hermetic-env.ts).\n",
  );
  process.exit(code === 0 ? 1 : code);
}
process.exit(code);
