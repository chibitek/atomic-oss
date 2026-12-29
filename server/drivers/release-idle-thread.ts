import type { ChildProcess } from "node:child_process";

/** Release an idle provider before Windows removes its working folder. */
export async function releaseIdleThread(threadId: string, child: ChildProcess | undefined, busy: boolean, close: (id: string, why: string) => void): Promise<void> {
  if (!child || busy) return;
  let timer: NodeJS.Timeout | undefined;
  let onClose: () => void = () => {};
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((resolve) => {
    onClose = resolve;
    child.once("close", onClose);
  });
  try {
    close(threadId, "working folder released");
    await Promise.race([exited, new Promise<void>((resolve) => { timer = setTimeout(resolve, 10_000); timer.unref(); })]);
  } finally {
    clearTimeout(timer);
    child.removeListener("close", onClose);
  }
}
