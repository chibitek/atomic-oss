import { expect, it } from "vitest";

import { imageBuildArgs } from "./image-build-args.ts";

it.each(["docker", "podman"] as const)("has %s remove a failed build's step containers", (runtime) => {
  expect(imageBuildArgs(runtime, "atomic-image", "/context")).toEqual(["build", "--force-rm", "-t", "atomic-image", "/context"]);
});

it("leaves the flag out for Apple's container tool, which rejects it", () => {
  expect(imageBuildArgs("container", "atomic-image", "/context")).toEqual(["build", "-t", "atomic-image", "/context"]);
});
