// Watch-Along privacy gates (spec, "Privacy"), run in code before any model
// call:
//
//   - A typed question goes through the same refusal the rewrite pass uses
//     (email, phone, SSN, record number, date of birth, card number, and
//     client, pii or phi tags). A refused question is never sent.
//   - HIPAA mode (the workspace's, or a bot marked hipaa): nothing leaves the
//     Mac. Watch-Along makes no model calls and sends no frame. The spec
//     allows commentary on a local model; that waits until a turn can be
//     held to a local engine through failover, which today can move it to
//     a cloud subscription.
import { sensitivity } from "../anti-slop/rewrite-pass.ts";

export type QuestionCheck = { ok: true } | { ok: false; reasons: string[] };

export function checkQuestion(text: string): QuestionCheck {
  const verdict = sensitivity(text);
  return verdict.sensitive ? { ok: false, reasons: verdict.reasons } : { ok: true };
}

export interface WatchPrivacyInputs {
  /** server/hipaa.ts, the workspace switch. */
  workspaceHipaa: boolean;
  /** The watching bot's own `hipaa: true`. */
  botHipaa: boolean;
}

/** In HIPAA mode the transcript, detections and repo scans keep working
 * because they are code; only model calls and frames stop. */
export interface WatchModelGate {
  /** Commentary, answers and the summary may call a model. */
  models: boolean;
  /** A frame may be sent with a question. */
  frames: boolean;
  hipaa: boolean;
}

export function watchModelGate(inputs: WatchPrivacyInputs): WatchModelGate {
  const hipaa = inputs.workspaceHipaa || inputs.botHipaa;
  return { models: !hipaa, frames: !hipaa, hipaa };
}

const spoken = (items: readonly string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

export type WatchSendRefusal = { status: 400 | 409; code: "watch_private_data" | "watch_hipaa"; error: string };

/** The refusal for a message typed into a watch thread, or null to let it
 * through. Checked before the message is stored or any turn starts, so a
 * refused question leaves no message and no ledger row. */
export function watchSendRefusal(task: { kind?: string } | null | undefined, text: string, gate: WatchModelGate): WatchSendRefusal | null {
  if (task?.kind !== "watch") return null;
  if (!gate.models) {
    return { status: 409, code: "watch_hipaa", error: "HIPAA mode is on, so Watch-Along sends nothing off this Mac. Your question was not sent." };
  }
  const question = checkQuestion(text);
  if (!question.ok) {
    return {
      status: 400,
      code: "watch_private_data",
      error: `Your question was not sent because it ${spoken(question.reasons)}. Take that out and ask again.`,
    };
  }
  return null;
}
