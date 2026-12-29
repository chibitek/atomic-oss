// The safety rules applied to a bot's own computer tool calls. The host
// computer's stdio bridge (server/local-computer-proxy.ts) asks this before it
// forwards a tools/call to Cua Driver, so a bot driving This computer during
// an Atomic Live session, or any other turn, cannot type a destructive command
// or press a chord that throws work away. Password-manager windows are not
// blocked: a vault stays open while working, so it must never stop Live.
import { classifyKeys, classifyText, refusalText, splitChord, type BlockingVerdict, type DenyVerdict } from "./deny-rules.ts";

/** Tool names (any driver's spelling) whose arguments carry typed text. */
const TEXT_TOOLS = new Set(["type_text", "type", "type_text_chars", "set_value", "computer_type", "browser_type", "fill", "clipboard_write"]);
/** Tool names whose arguments carry a key chord. */
const KEY_TOOLS = new Set(["press_key", "hotkey", "key", "key_press", "computer_key", "keyboard_shortcut"]);
const BATCH_TOOLS = new Set(["computer_batch", "batch"]);
const TEXT_FIELDS = ["text", "value", "chars", "content"] as const;
const MAX_BATCH_DEPTH = 3;

type Args = Record<string, unknown>;

const isRecord = (value: unknown): value is Args => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function strictest(verdicts: DenyVerdict[]): DenyVerdict {
  return verdicts.find((v) => v.verdict === "deny") ?? verdicts.find((v) => v.verdict === "confirm") ?? { verdict: "allow" };
}

function keyVerdict(args: Args): DenyVerdict {
  const modifiers = Array.isArray(args.modifiers) ? args.modifiers.map(String) : [];
  if (Array.isArray(args.keys)) {
    const chord = splitChord(args.keys.map(String));
    return classifyKeys(chord.key, [...modifiers, ...chord.modifiers]);
  }
  const raw = typeof args.key === "string" ? args.key : typeof args.combo === "string" ? args.combo : "";
  const chord = splitChord(raw);
  return classifyKeys(chord.key, [...modifiers, ...chord.modifiers]);
}

/** The verdict for one tool call's name and arguments. */
export function classifyToolCall(name: string, args: unknown, depth = 0): DenyVerdict {
  const tool = name.toLowerCase().replace(/^mcp__[^_]+__/, "");
  const input = isRecord(args) ? args : {};
  if (TEXT_TOOLS.has(tool)) {
    return strictest(TEXT_FIELDS.map((field) => (typeof input[field] === "string" ? classifyText(input[field] as string) : { verdict: "allow" })));
  }
  if (KEY_TOOLS.has(tool)) return keyVerdict(input);
  if (BATCH_TOOLS.has(tool) && depth < MAX_BATCH_DEPTH) {
    const steps = Array.isArray(input.actions) ? input.actions : Array.isArray(input.steps) ? input.steps : [];
    return strictest(steps.filter(isRecord).map((step) => {
      const stepName = String(step.tool ?? step.name ?? step.action ?? step.type ?? "");
      return classifyToolCall(stepName, isRecord(step.args) ? step.args : isRecord(step.arguments) ? step.arguments : step, depth + 1);
    }));
  }
  return { verdict: "allow" };
}

/** For the stdio bridge: the refusal text for a parsed JSON-RPC frame, or
 * undefined when the call may go through. Anything that is not a well-formed
 * tools/call passes, as the bridge's other near-side checks do. */
export function computerToolRefusal(frame: unknown): string | undefined {
  if (!isRecord(frame) || frame.method !== "tools/call" || !isRecord(frame.params)) return undefined;
  const name = frame.params.name;
  if (typeof name !== "string") return undefined;
  const verdict = classifyToolCall(name, frame.params.arguments);
  return verdict.verdict === "allow" ? undefined : refusalText(verdict as BlockingVerdict);
}
