// Cua Driver children get no keys or tokens (server/child-env.ts).
import { describe, expect, it } from "vitest";
import { credentialFreeEnv } from "../child-env.ts";

describe("credentialFreeEnv", () => {
  it("drops every name that looks like a credential", () => {
    const env = credentialFreeEnv({
      PATH: "/usr/bin",
      HOME: "/Users/x",
      OPENAI_API_KEY: "a",
      ANTHROPIC_API_KEY: "b",
      MY_SERVICE_APIKEY: "c",
      STRIPE_SECRET_KEY: "d",
      GITHUB_TOKEN: "e",
      SLACK_AUTH_TOKEN: "f",
      DB_PASSWORD: "g",
      BACKUP_GPG_PASSPHRASE: "h",
      AWS_SECRET_ACCESS_KEY: "i",
      TOKENIZERS_PARALLELISM: "false",
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/Users/x", TOKENIZERS_PARALLELISM: "false" });
  });

  it("keeps the driver's own settings", () => {
    expect(credentialFreeEnv({ PATH: "/a", X_API_KEY: "k" }, { PATH: "/b", CUA_SOCKET: "/tmp/s" })).toEqual({ PATH: "/b", CUA_SOCKET: "/tmp/s" });
  });
});
