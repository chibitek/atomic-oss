// Live terminal sessions for the Computer panel's Terminal tab
// (docs/computer-terminal.md). One shell per session, owned by the person at
// the desktop: a bot never sees these routes.
//
// No native PTY module ships with the app (the server is a self-contained
// bundle, electron-builder.yml), so a PTY comes from the OS: BSD/util-linux
// `script` on macOS and Linux. Windows runs the shell over plain pipes.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

import { withoutHarnessSecrets } from "./child-env.ts";

export interface TerminalSpec {
  /** The program to run and its arguments. */
  command: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  cols: number;
  rows: number;
  /** Shown in the tab: "Local VM", "This computer", ... */
  label: string;
}

export interface TerminalSession {
  id: string;
  label: string;
  /** Who opened it; only that auth owner may attach, type or close. */
  owner: string;
  startedAt: number;
  exited: { code: number | null; signal: string | null } | null;
  write(data: string): void;
  close(): void;
  /** Replays what the shell printed so far, then follows. Returns unsubscribe. */
  subscribe(listener: (event: TerminalEvent) => void): () => void;
}

export type TerminalEvent =
  | { type: "output"; data: string }
  | { type: "exit"; code: number | null; signal: string | null };

const REPLAY_CAP = 64 * 1024;
export const MAX_SESSIONS = 8;
/** A shell nobody is watching closes after this long. A phone that is put
 * away, killed or loses its connection never sends the close, and without
 * this its shells would hold slots until the server restarts. Reattaching
 * inside the window gets the replay and the same shell back. */
export const DETACHED_CLOSE_MS = 10 * 60_000;

/** The argv that gives `spec.command` a real terminal on this platform. On
 * Windows there is none: the shell talks over pipes (no colours, no cursor
 * keys; a line console). */
export function ptyWrap(spec: Pick<TerminalSpec, "command" | "args">, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  // BSD script refuses a socket on stdin (Node's child pipes are socketpairs:
  // "tcgetattr/ioctl: Operation not supported on socket"), so a `cat` behind a
  // process substitution hands it a FIFO instead.
  if (platform === "darwin") return { command: "bash", args: ["-c", 'exec script -q /dev/null "$@" < <(cat)', "atomic-terminal", spec.command, ...spec.args] };
  if (platform === "linux") {
    const line = [spec.command, ...spec.args].map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(" ");
    return { command: "script", args: ["-qfc", line, "/dev/null"] };
  }
  return { command: spec.command, args: spec.args };
}

/** A shell prefix that sizes the terminal once, at open. Later resizes are
 * ignored. ponytail: fixed size per session; node-pty (ioctl TIOCSWINSZ) if
 * live resize matters. */
export function sizedShell(cols: number, rows: number, shell: string): string[] {
  return ["sh", "-c", `stty cols ${cols} rows ${rows} 2>/dev/null; exec ${shell}`];
}

export function clampSize(value: unknown, fallback: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(500, Math.max(10, n));
}

export class TerminalRegistry {
  private sessions = new Map<string, TerminalSession>();
  private platform: NodeJS.Platform;
  private detachedCloseMs: number;

  constructor(platform: NodeJS.Platform = process.platform, detachedCloseMs = DETACHED_CLOSE_MS) {
    this.platform = platform;
    this.detachedCloseMs = detachedCloseMs;
  }

  get size(): number {
    return this.sessions.size;
  }

  get(id: string): TerminalSession | undefined {
    return this.sessions.get(id);
  }

  open(spec: TerminalSpec, owner: string): TerminalSession {
    if (this.sessions.size >= MAX_SESSIONS) throw Object.assign(new Error(`at most ${MAX_SESSIONS} terminals can be open at once`), { status: 429 });
    const wrapped = ptyWrap(spec, this.platform);
    const child: ChildProcess = spawn(wrapped.command, wrapped.args, {
      cwd: spec.cwd,
      env: withoutHarnessSecrets({ ...process.env, TERM: "xterm-256color", COLUMNS: String(spec.cols), LINES: String(spec.rows), ...spec.env }),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const id = randomUUID();
    const listeners = new Set<(event: TerminalEvent) => void>();
    let replay = "";
    let detached: ReturnType<typeof setTimeout> | null = null;
    const watchDetached = () => {
      if (detached || listeners.size) return;
      detached = setTimeout(() => session.close(), this.detachedCloseMs);
      detached.unref?.();
    };
    const attached = () => {
      if (detached) clearTimeout(detached);
      detached = null;
    };
    const emit = (event: TerminalEvent) => {
      if (event.type === "output") replay = (replay + event.data).slice(-REPLAY_CAP);
      for (const listener of listeners) listener(event);
    };
    child.stdin?.on("error", () => {});
    const decoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    child.stdout?.on("data", (chunk: Buffer) => emit({ type: "output", data: decoder.write(chunk) }));
    child.stderr?.on("data", (chunk: Buffer) => emit({ type: "output", data: errDecoder.write(chunk) }));
    const session: TerminalSession = {
      id,
      label: spec.label,
      owner,
      startedAt: Date.now(),
      exited: null,
      write: (data) => {
        if (session.exited || !child.stdin?.writable) return;
        child.stdin.write(data);
      },
      close: () => {
        if (session.exited) return;
        child.kill("SIGHUP");
        setTimeout(() => { if (!session.exited) child.kill("SIGKILL"); }, 2_000).unref();
      },
      subscribe: (listener) => {
        if (replay) listener({ type: "output", data: replay });
        if (session.exited) {
          listener({ type: "exit", ...session.exited });
          return () => {};
        }
        listeners.add(listener);
        attached();
        return () => {
          listeners.delete(listener);
          if (!session.exited) watchDetached();
        };
      },
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (session.exited) return;
      attached();
      session.exited = { code, signal };
      child.stdin?.end();
      emit({ type: "exit", code, signal });
      listeners.clear();
      this.sessions.delete(id);
    };
    child.on("error", (error) => {
      emit({ type: "output", data: `\r\n${error.message}\r\n` });
      finish(null, null);
    });
    child.on("exit", finish);
    this.sessions.set(id, session);
    watchDetached();
    return session;
  }

  closeAll(): void {
    for (const session of this.sessions.values()) session.close();
  }
}
