// `chibi terminal --bot ID [--place vm|cloud|local] [--thread ID]`: the
// Computer panel's Terminal tab in this terminal, through the running server
// (server/routes/terminal.ts). Loopback is the owner, so the shell is the
// desktop's; a service-trust server refuses it like any other caller.
//
// Keys go to the shell as typed (raw mode), Ctrl-C included. Ctrl-] closes
// the shell and returns, as in telnet.

export type TerminalPlace = "vm" | "cloud" | "local";

export interface TerminalCliOptions {
  port: number;
  botId: string;
  place: TerminalPlace;
  threadId?: string;
}

export interface TerminalCliIo {
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?(raw: boolean): unknown };
  stdout: { write(text: string): unknown; columns?: number; rows?: number };
  error(line: string): void;
  fetch?: typeof fetch;
}

const CLOSE_KEY = "\x1d";
const HEADERS = { "content-type": "application/json", "x-openmausbot-cli": "1" };

export async function runTerminal(options: TerminalCliOptions, io: TerminalCliIo): Promise<number> {
  const call = io.fetch ?? fetch;
  const base = `http://127.0.0.1:${options.port}`;
  let opened: Response;
  try {
    opened = await call(`${base}/api/bots/${encodeURIComponent(options.botId)}/terminal`, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ place: options.place, threadId: options.threadId, cols: io.stdout.columns, rows: io.stdout.rows }),
    });
  } catch {
    io.error(`no server answered on port ${options.port}; start it with chibi start`);
    return 1;
  }
  const body = await opened.json().catch(() => ({})) as { id?: string; error?: string };
  if (!opened.ok || !body.id) {
    io.error(body.error ?? `Server returned ${opened.status}`);
    return 1;
  }
  const session = `${base}/api/terminal/${encodeURIComponent(body.id)}`;
  const stream = await call(`${session}/stream`, { headers: HEADERS });
  if (!stream.ok || !stream.body) {
    io.error(`the terminal stream did not open (${stream.status})`);
    return 1;
  }

  const reader = stream.body.getReader();
  // Keystrokes go out one request at a time so they arrive in order.
  let sending = Promise.resolve();
  const onKeys = (chunk: Buffer | string) => {
    const data = chunk.toString();
    if (data.includes(CLOSE_KEY)) {
      void reader.cancel();
      return;
    }
    sending = sending.then(() => call(`${session}/input`, { method: "POST", headers: HEADERS, body: JSON.stringify({ data }) }).then(() => undefined, () => undefined));
  };
  const raw = Boolean(io.stdin.isTTY && io.stdin.setRawMode);
  if (raw) io.stdin.setRawMode!(true);
  io.stdin.on("data", onKeys);
  io.stdin.resume();

  let code: number | null = null;
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        // Blank lines are the server's keepalive.
        if (!line.trim()) continue;
        const event = JSON.parse(line) as { type: string; data?: string; code?: number | null };
        if (event.type === "output" && event.data) io.stdout.write(event.data);
        if (event.type === "exit") code = event.code ?? 0;
      }
    }
  } catch {
    // The stream was cut (Ctrl-], or the server went away); the shell is closed below.
  } finally {
    io.stdin.off("data", onKeys);
    if (raw) io.stdin.setRawMode!(false);
    io.stdin.pause();
  }
  await sending;
  await call(session, { method: "DELETE", headers: HEADERS }).catch(() => undefined);
  return code ?? 0;
}
