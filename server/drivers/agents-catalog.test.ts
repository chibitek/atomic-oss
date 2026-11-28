import { describe, expect, it } from "vitest";

import { PRIVATE_BOT_HIDDEN_TOOLS } from "../agent-tool-policy.ts";
import { availableTools, catalogProfileFromEnv, deferredTools } from "./agents-catalog.ts";

const HANDOFFS = ["coordinate_bots", "delegate_bot", "start_thread", "ask_bot"];

const property = (env: NodeJS.ProcessEnv, name: string) => {
  const tool = availableTools(catalogProfileFromEnv({ OMB_BOT_ID: "bot-a", ...env })).find((entry) => entry.name === name);
  return (tool?.inputSchema as { properties?: Record<string, Record<string, unknown>> } | undefined)?.properties?.authorization_message_ids;
};

describe("authorization_message_ids", () => {
  it.each(HANDOFFS)("%s takes up to five of the user's message ids, optionally", (name) => {
    const env = name === "coordinate_bots" ? { OMB_ROOM_TURN: "1" } : {};
    const schema = property(env, name);
    expect(schema).toMatchObject({ type: "array", items: { type: "string" }, maxItems: 5 });
    expect(String(schema?.description)).toContain(
      "ids of the user's own messages in your conversations that authorize this; Atomic verifies and quotes them to the recipient",
    );
    const tool = availableTools(catalogProfileFromEnv({ OMB_BOT_ID: "bot-a", ...env })).find((entry) => entry.name === name);
    expect((tool?.inputSchema as { required?: string[] } | undefined)?.required ?? []).not.toContain("authorization_message_ids");
  });

  it("stays out of an external runtime's catalog", () => {
    expect(property({ OMB_EXTERNAL_RUNTIME: "1" }, "ask_bot")).toBeUndefined();
    expect(property({ OMB_EXTERNAL_RUNTIME: "1" }, "delegate_bot")).toBeUndefined();
  });
});

describe("the Private Bot's catalog (Erick, 2026-10-24)", () => {
  const names = (env: NodeJS.ProcessEnv) => {
    const profile = catalogProfileFromEnv({ OMB_BOT_ID: "bot-a", ...env });
    return [...availableTools(profile).map((tool) => tool.name), ...deferredTools(profile).map((tool) => tool.name)];
  };

  it.each([{}, { OMB_ROOM_TURN: "1" }])("shows no bot, team or room setup tools to the Private Bot (%o)", (env) => {
    const company = names(env);
    const mine = names({ ...env, OMB_PRIVATE_BOT: "1" });
    expect(company).toEqual(expect.arrayContaining(["post_to_room"]));
    for (const tool of PRIVATE_BOT_HIDDEN_TOOLS) expect(mine).not.toContain(tool);
    // It keeps the tools it reaches Chibi with.
    expect(mine).toEqual(expect.arrayContaining(env.OMB_ROOM_TURN ? ["coordinate_bots", "list_bots"] : ["ask_bot", "delegate_bot", "list_bots"]));
  });

  it("leaves every other bot's catalog as it was", () => {
    expect(names({ OMB_PRIVATE_BOT: "0" })).toEqual(names({}));
    expect(names({})).toEqual(expect.arrayContaining(["create_bot", "start_bot_interview", "list_team_setup"]));
  });
});
