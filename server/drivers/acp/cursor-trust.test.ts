import { describe, expect, it } from "vitest";
import { isAppOwnedWorkspace } from "./cursor.ts";

describe("cursor workspace trust", () => {
  const data = "/Users/x/.atomic-app";
  it("trusts the app's own task workspaces and bot desks", () => {
    expect(isAppOwnedWorkspace(data + "/task-workspaces/bot/thread", data)).toBe(true);
    expect(isAppOwnedWorkspace(data + "/workspaces/bot", data)).toBe(true);
  });
  it("leaves any other folder for the user to trust", () => {
    expect(isAppOwnedWorkspace("/Users/x/projects/app", data)).toBe(false);
    expect(isAppOwnedWorkspace(data + "/task-workspaces", data)).toBe(false);
    expect(isAppOwnedWorkspace(data + "/task-workspaces/../secrets", data)).toBe(false);
    expect(isAppOwnedWorkspace(undefined, data)).toBe(false);
  });
});

