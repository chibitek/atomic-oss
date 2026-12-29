import { homedir } from "node:os";
import { describe, expect, it } from "vitest";

import { findSecrets, redactSecrets, sanitizeTestEnv, secretValues } from "./hermetic-env.ts";

// Built at runtime so this file never holds a credential-shaped literal.
const fakePerplexity = "pplx-" + "Ab1".repeat(16);
const fakeGitHub = "ghp_" + "x9Z".repeat(12);

describe("hermetic test environment", () => {
  it("runs every test without credential variables and with a throwaway home", () => {
    expect(sanitizeTestEnv({ ...process.env })).toEqual([]);
    expect(homedir()).toContain("omb-test-home-");
  });

  it("strips credentials by name and by value, and keeps everything else", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin",
      PERPLEXITY_API_KEY: "anything",
      GH_TOKEN: "anything",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      AWS_PROFILE: "work",
      GIT_AUTHOR_NAME: "Atomic CI",
      INNOCENT_LOOKING: fakeGitHub,
      LANG: "en_US.UTF-8",
    };
    expect(sanitizeTestEnv(env).sort()).toEqual(["AWS_PROFILE", "GH_TOKEN", "INNOCENT_LOOKING", "PERPLEXITY_API_KEY", "SSH_AUTH_SOCK"]);
    expect(env).toEqual({ PATH: "/usr/bin", GIT_AUTHOR_NAME: "Atomic CI", LANG: "en_US.UTF-8" });
  });

  it("finds and redacts credential shapes and literal credential values, never test fixtures", () => {
    const literal = "a-custom-secret-value-1234";
    const known = secretValues({ MY_SERVICE_TOKEN: literal, SOCKET_AUTH: "/tmp/socket-path-here", SHORT_TOKEN: "abc" });
    expect(known).toEqual([literal]);

    const output = `expected { PERPLEXITY_API_KEY: '${fakePerplexity}' } and ${literal}; fixtures pplx-a sk-test ghp_short`;
    const findings = findSecrets(output, known);
    expect(findings.map((finding) => finding.name)).toEqual(["Perplexity API key", "value of a credential variable"]);
    expect(JSON.stringify(findings)).not.toContain(fakePerplexity);
    expect(JSON.stringify(findings)).not.toContain(literal);

    const redacted = redactSecrets(output, known);
    expect(redacted).not.toContain(fakePerplexity);
    expect(redacted).not.toContain(literal);
    expect(redacted).toContain("fixtures pplx-a sk-test ghp_short");
  });
});
