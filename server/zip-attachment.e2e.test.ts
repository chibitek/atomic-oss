// Real server and fake Claude CLI: a person's attached .zip reaches the
// engine with its file list, while the stored message keeps only the tag.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

/** One stored file, "hello.txt" (5 bytes), as a minimal zip. */
function helloZip(): Buffer {
  const name = Buffer.from("hello.txt");
  const data = Buffer.from("hello");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(5, 18);
  local.writeUInt32LE(5, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(5, 20);
  central.writeUInt32LE(5, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + 5, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

it("hands the engine an attached zip's file list and stores the message unchanged", async () => {
  const fixture = await launchVerificationServer(process.env);
  const cli = (...args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  try {
    const archive = join(fixture.info.dataDir, "tmp", "bundle.zip");
    writeFileSync(archive, helloZip());
    const { bot } = await cli("new-bot", "--name", "Unzipper");
    const text = `what is inside?\n\n<attached-file path="${archive}" name="bundle.zip" />`;
    await cli("send", "--bot", bot.id, "--text", text);
    await cli("wait", "--bot", bot.id, "--timeout", "20");
    const dump = JSON.parse(readFileSync(join(fixture.info.dataDir, "fake-claude-dump.json"), "utf8"));
    const content = dump.prompt.message.content;
    const sent = typeof content === "string" ? content : content.map((part: any) => part.text ?? "").join("");
    expect(sent).toContain(`<attached-file path="${archive}" name="bundle.zip" />\n<zip-contents entries="1" uncompressed="5 B">\nhello.txt (5 B)\n</zip-contents>`);
    const response = await fetch(`${fixture.info.url}/api/threads/${bot.activeTaskId}/messages?limit=20`);
    const stored = (await response.json() as any).messages.find((message: any) => message.role === "user");
    expect(stored.text).toBe(text);
  } finally {
    await fixture.close();
  }
}, 120_000);
