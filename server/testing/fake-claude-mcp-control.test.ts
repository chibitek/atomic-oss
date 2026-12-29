import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("retains the launch catalog for control requests after its config is removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-cli-catalog-"));
  const config = join(dir, "mcp.json");
  writeFileSync(config, JSON.stringify({ mcpServers: { nexus: {} } }));
  try {
    const helper = new URL("./fake-claude-mcp-control.ts", import.meta.url).href;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      process.argv.push('--mcp-config', ${JSON.stringify(config)});
      const { fakeClaudeMcpControl } = await import(${JSON.stringify(helper)});
      const { unlinkSync } = await import('node:fs');
      unlinkSync(${JSON.stringify(config)});
      fakeClaudeMcpControl({ type: 'control_request', request_id: 'second-turn', request: { subtype: 'mcp_status' } });
    `], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).response).toEqual({ subtype: "success", request_id: "second-turn", response: { mcpServers: [{ name: "nexus", status: "connected" }] } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
