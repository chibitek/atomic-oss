// Every request the iOS app makes, as "METHOD /path" with ids filled in by a
// sample UUID. Shared by the proxy allowlist test and the terminal parity test.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const IOS_SOURCES = join(import.meta.dirname, "../../ios/Sources/CompanionCore");
export const SAMPLE_ID = "00000000-0000-4000-8000-000000000001";

export function iosRequests(): string[] {
  const calls = new Set<string>();
  for (const file of readdirSync(IOS_SOURCES).filter((name) => name.endsWith(".swift"))) {
    const source = readFileSync(join(IOS_SOURCES, file), "utf8");
    for (const match of source.matchAll(/makeRequest\(\s*"(GET|POST|PATCH|PUT|DELETE)",\s*"([^"]+)"/g)) {
      calls.add(`${match[1]} ${match[2]!.replace(/\\\([^)]*\)/g, SAMPLE_ID).split("?")[0]}`);
    }
  }
  return [...calls].sort();
}
