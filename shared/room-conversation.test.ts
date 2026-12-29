import { describe, expect, it } from "vitest";

import { CONVERSATION_IDLE_MS, addressedBots, taggedInRoom, type ConversationMessage } from "./room-conversation.ts";

const T0 = Date.parse("2026-12-24T16:27:38Z");
const people = [{ userId: "erick", name: "Erick Grau" }, { userId: "cristina", name: "Cristina Luongo" }];
const bots = [{ id: "chibi-erick", displayName: "Chibi · Erick" }, { id: "chibi-cristina", displayName: "Chibi · Cristina" }];

const person = (authorUserId: string, body: string, mentions: string[] = []): Omit<ConversationMessage, "at"> => ({ kind: "human", authorUserId, botId: null, body, mentions });
const chibi = (botId: string, body = "What do you need?"): Omit<ConversationMessage, "at"> => ({ kind: "bot", authorUserId: null, botId, body, mentions: [] });
const system = (body: string): Omit<ConversationMessage, "at"> => ({ kind: "system", authorUserId: null, botId: null, body, mentions: [] });

function addressed(history: Omit<ConversationMessage, "at">[], body: string, from = "erick", later = 60_000) {
  const messages = history.map((message, index) => ({ ...message, at: new Date(T0 + index * 1_000).toISOString() }));
  return addressedBots({ body, authorUserId: from, bots, people, messages, now: T0 + history.length * 1_000 + later });
}

describe("who a Channel message is for", () => {
  it("answering a Chibi's question reaches it without another tag", () => {
    expect(addressed([person("erick", "@Chibi · Erick", ["chibi-erick"]), chibi("chibi-erick", "Hi Erick, Chibi is here. What do you need?")],
      "Check Mochii. what is my day like")).toEqual(["chibi-erick"]);
  });

  it("the conversation carries on over several messages, and while the Chibi is still working", () => {
    const asked = person("erick", "Check Mochii", ["chibi-erick"]);
    expect(addressed([asked, chibi("chibi-erick"), person("erick", "and tomorrow?", ["chibi-erick"])], "also Friday")).toEqual(["chibi-erick"]);
  });

  it("a message that got no answer before this fix still finds the Chibi before it", () => {
    expect(addressed([person("erick", "@Chibi · Erick", ["chibi-erick"]), chibi("chibi-erick"), person("erick", "Check Mochii")], "hello?")).toEqual(["chibi-erick"]);
  });

  it("anyone in the Channel can answer the Chibi that spoke last", () => {
    expect(addressed([person("erick", "@Chibi · Erick status?", ["chibi-erick"]), chibi("chibi-erick")], "what about Friday?", "cristina")).toEqual(["chibi-erick"]);
  });

  it("keeps every Chibi that was asked together, and only the asked one after a hand-off", () => {
    expect(addressed([person("erick", "@Chibi · Erick @Chibi · Cristina find a time", ["chibi-erick", "chibi-cristina"]), chibi("chibi-erick"), chibi("chibi-cristina")], "earlier please"))
      .toEqual(["chibi-erick", "chibi-cristina"]);
    expect(addressed([person("erick", "@Chibi · Erick ask Cristina's", ["chibi-erick"]), chibi("chibi-erick"), chibi("chibi-cristina")], "book it")).toEqual(["chibi-erick"]);
  });

  it("a tag decides on its own: another Chibi, or a person", () => {
    const history = [person("erick", "@Chibi · Erick hi", ["chibi-erick"]), chibi("chibi-erick")];
    expect(addressed(history, "@Chibi · Cristina are you free?")).toEqual(["chibi-cristina"]);
    expect(addressed(history, "@Cristina did you see this?")).toEqual([]);
    expect(addressed([...history, person("erick", "@Cristina Luongo did you see this?")], "it looks good")).toEqual([]);
  });

  it("stays out of people talking to each other", () => {
    expect(addressed([person("erick", "@Chibi · Erick hi", ["chibi-erick"]), chibi("chibi-erick"), person("cristina", "lunch?")], "sure")).toEqual([]);
    expect(addressed([], "good morning")).toEqual([]);
  });

  it("system lines do not end the conversation, a long silence does", () => {
    const history = [person("erick", "@Chibi · Erick hi", ["chibi-erick"]), chibi("chibi-erick"), system("Chibi · Cristina is away.")];
    expect(addressed(history, "thanks, and Friday?")).toEqual(["chibi-erick"]);
    expect(addressed(history, "good morning", "erick", CONVERSATION_IDLE_MS + 5_000)).toEqual([]);
  });

  it("never calls a Chibi that has left", () => {
    expect(addressed([person("erick", "@Chibi hi", ["gone"]), chibi("gone")], "hello?")).toEqual([]);
  });

  it("finds people by first or full name, not inside an email address", () => {
    expect(taggedInRoom("@cristina and @Erick Grau", { bots, people }).people.sort()).toEqual(["cristina", "erick"]);
    expect(taggedInRoom("write to a@cristina.com", { bots, people })).toEqual({ bots: [], people: [] });
  });

  it("@everyone reaches every Chibi and person, @bots only Chibis, @people only people", () => {
    const allBots = ["chibi-erick", "chibi-cristina"];
    const allPeople = ["erick", "cristina"];
    expect(taggedInRoom("@everyone status?", { bots, people })).toEqual({ bots: allBots, people: allPeople });
    expect(taggedInRoom("hi @Bots, status?", { bots, people })).toEqual({ bots: allBots, people: [] });
    expect(taggedInRoom("@people lunch?", { bots, people })).toEqual({ bots: [], people: allPeople });
    expect(addressed([], "@everyone status?")).toEqual(allBots);
  });

  it("@people keeps the Chibis out, and out of what follows", () => {
    const history = [person("erick", "@Chibi · Erick hi", ["chibi-erick"]), chibi("chibi-erick")];
    expect(addressed(history, "@people lunch?")).toEqual([]);
    expect(addressed([...history, person("erick", "@people lunch?")], "at noon")).toEqual([]);
  });

  it("a group tag is a whole word, and a real name comes before it", () => {
    expect(taggedInRoom("me@everyone.com @everyones", { bots, people })).toEqual({ bots: [], people: [] });
    const named = { bots: [...bots, { id: "hr", displayName: "People Bot · Erick" }], people: [...people, { userId: "bots", name: "Bots Smith" }] };
    expect(taggedInRoom("@People Bot · Erick who is out?", named)).toEqual({ bots: ["hr"], people: [] });
    expect(taggedInRoom("@Bots hello", named)).toEqual({ bots: [], people: ["bots"] });
  });

  it("a first name two people share reaches both", () => {
    expect(taggedInRoom("@Chris?", { bots, people: [{ userId: "a", name: "Chris Lee" }, { userId: "b", name: "Chris Wong" }] }).people).toEqual(["a", "b"]);
  });
});
