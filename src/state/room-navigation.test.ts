import { describe, expect, it } from "vitest";
import { initialState, reducer } from "./store";


describe("shared room navigation", () => {
  it("clears a stale room selection when opening a list or invite", () => {
    const selected = reducer(initialState, { type: "showTeamRooms", roomId: "previous", kind: "channel" });
    expect(reducer(selected, { type: "showTeamRooms" }).teamRooms).toMatchObject({ roomId: null, kind: "room" });
    expect(reducer(selected, { type: "showTeamRooms", kind: "channel" }).teamRooms).toMatchObject({ roomId: null, kind: "channel" });
    expect(reducer(selected, { type: "showTeamRooms", joinLink: "invite" }).teamRooms).toMatchObject({ roomId: null, joinLink: "invite" });
  });
});
