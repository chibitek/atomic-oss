import { execFileSync } from "node:child_process";
import { hostname } from "node:os";

const MAX_NAME_CHARS = 80;

/** A label safe to hand to a phone: printable, trimmed, bounded. */
export function cleanComputerLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const printable = [...raw].filter((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code >= 32 && code !== 127;
  }).join("").trim();
  if (!printable) return null;
  return [...printable].slice(0, MAX_NAME_CHARS).join("");
}

type RunCommand = (command: string, args: string[]) => string;

const runCommand: RunCommand = (command, args) =>
  execFileSync(command, args, { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] });

/** The name the owner gave this machine: macOS's Computer Name from Sharing
 * settings, the host name elsewhere. Two computers owned by the same person
 * share the profile-derived server name, so this is what tells them apart. */
export function localComputerName(
  platform: NodeJS.Platform = process.platform,
  run: RunCommand = runCommand,
  host: () => string = hostname,
): string | null {
  if (platform === "darwin") {
    try {
      const name = cleanComputerLabel(run("/usr/sbin/scutil", ["--get", "ComputerName"]));
      if (name) return name;
    } catch {
      /* fall back to the host name */
    }
  }
  return cleanComputerLabel(host().replace(/\.local\.?$/i, ""));
}

/** The machine label of a MagicDNS name: `user-laptop` from `user-laptop.tail1234.ts.net`. */
export function tailnetHostLabel(magicDnsName: string | null | undefined): string | null {
  const label = magicDnsName?.trim().replace(/\.$/, "").split(".")[0];
  return cleanComputerLabel(label);
}
