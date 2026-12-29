import { describe, expect, it } from "vitest";

import { mentionChoicesForQuery } from "./mentions";
import { channelMentionChoices } from "./composer-channel";
import { taggedInRoom } from "../../shared/room-conversation";

const bots = [{ id: "chibi-erick", displayName: "Chibi · Erick", available: true }, { id: "chibi-cristina", displayName: "Chibi · Cristina", available: false }];
const people = [{ userId: "erick", name: "Erick Grau", isMe: true }, { userId: "cristina", name: "Cristina Luongo", isMe: false }];

describe("tagging in a Channel", () => {
  it("offers every Chibi, every other person, then the tags for all of them", () => {
    expect(channelMentionChoices({ bots, people }).map((choice) => choice.name)).toEqual(["Chibi · Erick", "Chibi · Cristina", "Cristina Luongo", "everyone", "bots", "people"]);
  });

  it("offers no tag that would reach nobody", () => {
    expect(channelMentionChoices({ bots, people: people.slice(0, 1) }).map((choice) => choice.name)).toEqual(["Chibi · Erick", "Chibi · Cristina", "everyone", "bots"]);
    expect(channelMentionChoices({ bots: [], people: people.slice(0, 1) })).toEqual([]);
  });

  it("finds a person by typing part of their name, and the tag resolves to that person only", () => {
    const choices = mentionChoicesForQuery(channelMentionChoices({ bots, people }), "luon");
    expect(choices.map((choice) => choice.id)).toEqual(["cristina"]);
    const sent = `@${choices[0]!.name} did you see this?`;
    expect(taggedInRoom(sent, { bots, people })).toEqual({ bots: [], people: ["cristina"] });
  });

  it("a Chibi's tag resolves to that Chibi, not its owner", () => {
    const [choice] = mentionChoicesForQuery(channelMentionChoices({ bots, people }), "chibi · cris");
    expect(taggedInRoom(`@${choice!.name} hi`, { bots, people })).toEqual({ bots: ["chibi-cristina"], people: [] });
  });
});
