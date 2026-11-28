// The docker CLI on a Mac is pinned to Colima's socket, so a Docker Desktop
// context left active can never take Atomic's docker calls.
import { describe, expect, it } from "vitest";

import { colimaDockerSocket, colimaProfile, dockerEnvForColima } from "./colima-docker.ts";

const noConfig = () => null;
const config = (currentContext: string) => () => JSON.stringify({ currentContext });

describe("colimaProfile", () => {
  it("follows a colima docker context and ignores every other one", () => {
    expect(colimaProfile({ HOME: "/h", DOCKER_CONTEXT: "colima-work" }, noConfig)).toBe("work");
    expect(colimaProfile({ HOME: "/h" }, config("colima-dev"))).toBe("dev");
    expect(colimaProfile({ HOME: "/h" }, config("colima"))).toBe("default");
    expect(colimaProfile({ HOME: "/h" }, config("desktop-linux"))).toBe("default");
    expect(colimaProfile({ HOME: "/h", DOCKER_CONTEXT: "desktop-linux" }, config("colima-dev"))).toBe("default");
    expect(colimaProfile({ HOME: "/h" }, noConfig)).toBe("default");
    expect(colimaProfile({ HOME: "/h" }, () => "not json")).toBe("default");
    expect(colimaProfile({ HOME: "/h", DOCKER_CONTEXT: "colima-../../x" }, noConfig)).toBe("default");
  });
});

describe("colimaDockerSocket", () => {
  it("uses COLIMA_HOME, then ~/.colima, then ~/.config/colima when only it holds the profile", () => {
    expect(colimaDockerSocket("default", { HOME: "/h", COLIMA_HOME: "/c" }, () => false)).toBe("/c/default/docker.sock");
    expect(colimaDockerSocket("default", { HOME: "/h" }, () => false)).toBe("/h/.colima/default/docker.sock");
    expect(colimaDockerSocket("work", { HOME: "/h" }, (p) => p === "/h/.config/colima/work")).toBe("/h/.config/colima/work/docker.sock");
  });
});

describe("dockerEnvForColima", () => {
  it("points DOCKER_HOST at Colima on macOS and drops a stray DOCKER_CONTEXT", () => {
    const env = dockerEnvForColima({ HOME: "/h", PATH: "/bin", DOCKER_CONTEXT: "desktop-linux", DOCKER_HOST: "unix:///var/run/docker.sock" }, "darwin", { read: config("desktop-linux"), exists: () => false });
    expect(env.DOCKER_HOST).toBe("unix:///h/.colima/default/docker.sock");
    expect(env.DOCKER_CONTEXT).toBeUndefined();
    expect(env.PATH).toBe("/bin");
  });

  it("follows the person's Colima profile", () => {
    expect(dockerEnvForColima({ HOME: "/h" }, "darwin", { read: config("colima-work"), exists: () => false }).DOCKER_HOST)
      .toBe("unix:///h/.colima/work/docker.sock");
  });

  it("leaves Linux and Windows untouched", () => {
    const env = { HOME: "/h", DOCKER_CONTEXT: "x" };
    expect(dockerEnvForColima(env, "linux")).toBe(env);
    expect(dockerEnvForColima(env, "win32")).toBe(env);
  });
});
