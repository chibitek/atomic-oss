import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killCliTree, spawnCli } from "../procs.ts";
import { codexConfigMcpServers, codexUserMcpOffArgs } from "./codex-mcp-names.ts";
import { codexPersonalSetupOffArgs } from "./codex-personal.ts";
import { codexToolSurfaceArgs } from "./codex-tool-surface.ts";

/** A separate ephemeral app-server: no chat bus, history, mounted integrations,
 * API billing fallback or provider-supplied file reads. Prompt travels on stdin. */
export async function codexImage(cli: string, env: NodeJS.ProcessEnv, prompt: string, signal: AbortSignal,
  diagnostic?: (event: { method?: string; itemType?: string; status?: string; imageBytes?: number; errorTerms?: string[] }) => void,
  model?: string): Promise<string> {
  signal.throwIfAborted();
  const cwd = await mkdtemp(join(tmpdir(), "atomic-avatar-"));
  const args = ["app-server", ...codexToolSurfaceArgs(),
    ...codexUserMcpOffArgs(codexConfigMcpServers(env, cwd)), ...codexPersonalSetupOffArgs(env, cwd),
    ...["shell_tool", "unified_exec", "view_image", "apps", "multi_agent", "multi_agent_v2", "code_mode"]
      .flatMap(name => ["-c", `features.${name}=false`]),
    "-c", "features.image_generation=true", "-c", 'web_search="disabled"',
    "-c", 'model_provider="openai"', "-c", 'forced_login_method="chatgpt"',
    "-c", "project_doc_max_bytes=0",
  ];
  let child: ReturnType<typeof spawnCli>;
  try { child = spawnCli(cli, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] }); }
  catch { await rm(cwd, { recursive: true, force: true }); throw new Error("Could not start image generation."); }
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();
  let nextId = 0, buffer = "", image: string | undefined, done = false;
  let resolveImage: (value: string) => void;
  let rejectImage: (reason: Error) => void;
  const result = new Promise<string>((resolve, reject) => { resolveImage = resolve; rejectImage = reject; });
  // The handshake may still be awaiting an RPC when an abort/exit occurs.
  void result.catch(() => {});
  const fail = () => {
    const error = new Error("Codex image generation did not complete.");
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    if (!done) rejectImage(error);
    done = true;
  };
  const send = (message: object) => { child.stdin!.write(JSON.stringify(message) + "\n", error => { if (error) fail(); }); };
  const request = (method: string, params: object) => new Promise<unknown>((resolve, reject) => {
    if (done) { reject(new Error("Image session ended.")); return; }
    const id = ++nextId; pending.set(id, { resolve, reject }); send({ id, method, params });
  });
  child.on("error", fail); child.on("exit", fail); child.stdin!.on("error", fail);
  child.stderr!.resume();
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > 32 * 1024 * 1024) { fail(); return; }
    for (;;) {
      const newline = buffer.indexOf("\n"); if (newline < 0) break;
      const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
      try {
        const message = JSON.parse(line) as { id?: number; method?: string; error?: unknown; result?: unknown;
          params?: { item?: { type?: string; status?: string; result?: string; text?: string }; turn?: { status?: string; error?: { message?: string } } } };
        if (message.method === "item/completed" || message.method === "turn/completed") diagnostic?.({ method: message.method,
          itemType: message.params?.item?.type, status: message.params?.turn?.status ?? message.params?.item?.status,
          imageBytes: message.params?.item?.type === "imageGeneration" ? message.params.item.result?.length ?? 0 : undefined,
          errorTerms: message.params?.turn?.error?.message?.match(/\b(?:usage|limit|quota|expired|auth|model|configuration|tools?|sandbox|rate|429|401|403|400|unsupported|invalid|image_generation|reasoning|summary|does not exist|not supported|not available|gpt-[\w.-]+)\b/gi) ?? undefined });
        if (message.method && message.id !== undefined) {
          // No permission, tool or user-input request can widen this session.
          send({ id: message.id, error: { code: -32601, message: "Not available in avatar generation." } });
          fail(); return;
        }
        if (message.id !== undefined) {
          const waiter = pending.get(message.id); pending.delete(message.id);
          if (message.error) waiter?.reject(new Error("Codex image request failed."));
          else waiter?.resolve(message.result);
        } else if (message.method === "item/completed" && message.params?.item?.type === "imageGeneration") {
          const item = message.params.item;
          if (item.status !== "failed" && typeof item.result === "string") image = item.result;
        } else if (message.method === "turn/completed") {
          if (message.params?.turn?.status !== "completed" || !image) { fail(); return; }
          done = true; resolveImage(image);
        }
      } catch { fail(); return; }
    }
  });
  signal.addEventListener("abort", fail, { once: true });
  try {
    if (signal.aborted) fail();
    await request("initialize", { clientInfo: { name: "atomic_avatar", version: "1" }, capabilities: { experimentalApi: true } });
    send({ method: "initialized", params: {} });
    const catalog = await request("model/list", { limit: 100 }) as { data?: { id?: string; model?: string; isDefault?: boolean; hidden?: boolean }[] };
    const choices = Array.isArray(catalog.data) ? catalog.data.filter(item => item && item.hidden !== true &&
      (typeof item.model === "string" || typeof item.id === "string")) : [];
    const choice = choices.find(item => item.id === model || item.model === model) ?? choices.find(item => item.isDefault) ?? choices[0];
    if (!choice) throw new Error("No subscription image model is available.");
    const started = await request("thread/start", { cwd, model: choice.model ?? choice.id, modelProvider: "openai", ephemeral: true, approvalPolicy: "never", sandbox: "read-only",
      developerInstructions: "Generate exactly one image with the native image generation tool. Do not run commands, read files, use other tools or ask for credentials." }) as { thread?: { id?: unknown } };
    if (typeof started.thread?.id !== "string") throw new Error("Missing image session.");
    await request("turn/start", { threadId: started.thread.id, input: [{ type: "text", text: prompt }],
      approvalPolicy: "never", sandboxPolicy: { type: "readOnly" } });
    return await result;
  } finally {
    signal.removeEventListener("abort", fail);
    fail();
    const stopped = await killCliTree(child);
    if (stopped) await rm(cwd, { recursive: true, force: true });
  }
}
