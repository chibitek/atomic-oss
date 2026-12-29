export function transportFailure(message: string): string {
  if (/timed out/i.test(message)) {
    return "Docker over SSH failed while checking the VPS: the connection timed out. Check that the VPS is online, SSH is reachable from this computer, and Docker is running on the VPS, then retry. No computer was reset.";
  }
  return `Docker over SSH failed while checking the VPS: ${message.trim().slice(0, 200) || "unknown transport error"}`;
}

/** Runs a read-only Docker inspection again after a lost connection. Never use
 * it for an exec or lifecycle mutation, whose outcome is then unknown. */
export async function retryLostInspection<T>(inspect: () => Promise<T>): Promise<T> {
  try {
    return await inspect();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/timed out|connection reset by peer|broken pipe/i.test(message)) throw error;
    return inspect();
  }
}
