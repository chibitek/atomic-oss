import { describe, expect, it } from "vitest";

import { cleanComputerLabel, localComputerName, tailnetHostLabel } from "../src/computer-name.ts";

describe("computer name", () => {
  it("prefers the macOS Computer Name", () => {
    const run = (command: string, args: string[]) => {
      expect(command).toBe("/usr/sbin/scutil");
      expect(args).toEqual(["--get", "ComputerName"]);
      return "Erick's MacBook Pro\n";
    };
    expect(localComputerName("darwin", run, () => "ignored.local")).toBe("Erick's MacBook Pro");
  });

  it("falls back to the host name without its .local suffix", () => {
    const failing = () => {
      throw new Error("scutil unavailable");
    };
    expect(localComputerName("darwin", failing, () => "user-laptop.local")).toBe("user-laptop");
    expect(localComputerName("linux", failing, () => "build-host")).toBe("build-host");
  });

  it("drops control characters and bounds the length", () => {
    expect(cleanComputerLabel("  Mac\u0007 mini\n")).toBe("Mac mini");
    expect(cleanComputerLabel("\n\t")).toBeNull();
    expect([...(cleanComputerLabel("x".repeat(200)) ?? "")]).toHaveLength(80);
  });

  it("takes the machine label from a MagicDNS name", () => {
    expect(tailnetHostLabel("user-laptop.tail1234.ts.net.")).toBe("user-laptop");
    expect(tailnetHostLabel(null)).toBeNull();
  });
});
