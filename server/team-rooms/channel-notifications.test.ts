import { describe, expect, it } from "vitest";

import { messageNotification } from "./channel.ts";

const member = (user_id: string, display_name: string, notify = "mentions") => ({ user_id, display_name, notify, role: "member" });
const state = (notify?: string) => ({
  room: { id: "r", title: "chieOS" },
  members: [member("erick", "Erick Grau"), member("cristina", "Cristina Luongo", notify)],
  bots: [{ id: "chibi-erick", display_name: "Chibi · Erick" }, { id: "chibi-cristina", display_name: "Chibi · Cristina" }],
  messages: [],
}) as unknown as Parameters<typeof messageNotification>[0];
const says = (body: string) => ({ author_kind: "human", author_user_id: "erick", author_name: "Erick Grau", body }) as unknown as Parameters<typeof messageNotification>[1];

describe("who a Channel message notifies", () => {
  it("a person tagged by name, @people or @everyone", () => {
    for (const body of ["@Cristina see this", "@Cristina Luongo see this", "@people lunch?", "@everyone status?"]) {
      expect(messageNotification(state(), says(body), "cristina")).toMatchObject({ body: `Erick Grau: ${body}` });
    }
  });

  it("nobody else: not for @bots, her Chibi, an email address, or the person who wrote it", () => {
    for (const body of ["@bots status?", "@Chibi · Cristina are you free?", "a@cristina.com", "good morning"]) {
      expect(messageNotification(state(), says(body), "cristina")).toBeNull();
    }
    expect(messageNotification(state(), says("@everyone status?"), "erick")).toBeNull();
  });

  it("a muted Channel stays quiet, even for @everyone", () => {
    expect(messageNotification(state("none"), says("@everyone status?"), "cristina")).toBeNull();
  });
});
