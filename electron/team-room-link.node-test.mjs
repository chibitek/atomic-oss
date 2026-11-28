import assert from "node:assert/strict";
import { test } from "node:test";

import { teamRoomJoinLinkFromCommandLine, teamRoomJoinLinkFromDeepLink } from "./team-room-link.mjs";

const TOKEN = "A".repeat(43);

test("a chibi://join link becomes the invite link to preview", () => {
  assert.equal(teamRoomJoinLinkFromDeepLink(`chibi://join/${TOKEN}`), `https://auth.example.invalid/atomic/join/${TOKEN}`);
  assert.equal(teamRoomJoinLinkFromCommandLine(["Atomic.exe", `chibi://join/${TOKEN}`]), `https://auth.example.invalid/atomic/join/${TOKEN}`);
});

test("anything else is ignored", () => {
  assert.equal(teamRoomJoinLinkFromDeepLink("chibi://join/short"), null);
  assert.equal(teamRoomJoinLinkFromDeepLink(`https://evil.example/join/${TOKEN}`), null);
  assert.equal(teamRoomJoinLinkFromDeepLink(`chibi://install?url=${TOKEN}`), null);
  assert.equal(teamRoomJoinLinkFromDeepLink("not a url"), null);
  assert.equal(teamRoomJoinLinkFromCommandLine(["--flag"]), null);
});
