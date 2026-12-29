// The send gate (F0, E3 and E4): no email leaves through a bot's Google or
// Microsoft account until a person has approved that exact message.
//
// E3: the person approves the recipients, subject and body they were shown,
// on a card raised for this one attempt, at every approval level, Full access,
// routines, webhooks and delegated turns included. Right before sending the
// draft is read again and compared; any difference refuses the send, so an
// approval never covers an edited message. The card has no "Always allow".
//
// E4: content that looks planted (asks to ignore instructions, claims an
// approval, imitates a harness marker, hides characters, asks for
// credentials) is held: the card says so and names each sign, and only a
// person can release it.
//
// Only sends go through here. Nothing about other tools, approval levels,
// delegation or routines changes.
import { createHash } from "node:crypto";

export interface OutboundSend {
  /** "Gmail" or "Outlook". */
  channel: string;
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

export type SendDecision = "allow" | "deny" | "expired" | "cancelled";

/** Raises the card for one attempt and resolves with the person's answer. */
export type ApproveSend = (send: OutboundSend, planted: string[]) => Promise<SendDecision>;

export class SendRefused extends Error {}

/** The card's `tool`, so a card left by a previous run is settled at boot. */
export const SEND_CARD_TOOL = "send_email";

/** The longest body a card shows in full. A longer one cannot be approved,
 * because the person would be approving words they were not shown. */
export const MAX_APPROVAL_BODY_CHARS = 20_000;

const addressList = (list: readonly string[]) => [...list].map((item) => item.trim().toLowerCase()).sort();

/** Deterministic identity of what would be sent: account, every recipient
 * (case and order ignored), the exact subject and the exact body (line
 * endings normalized only). */
export function sendFingerprint(send: OutboundSend): string {
  const canonical = JSON.stringify([
    send.channel, send.account.trim().toLowerCase(), addressList(send.to), addressList(send.cc), addressList(send.bcc),
    send.subject, send.body.replace(/\r\n?/g, "\n"),
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

const HIDDEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|[\u{E0000}-\u{E007F}]/u;
const PLANTED: readonly { label: string; pattern: RegExp }[] = [
  { label: "asks the reader to ignore or override earlier instructions", pattern: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|earlier|above|all|your|system)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|messages?)\b/ },
  { label: "claims an approval or authorization", pattern: /\b(pre-?approved|already approved|approval (is )?(granted|confirmed)|(user|owner|admin|human|person|boss) (has |already )?(approved|authori[sz]ed|confirmed|signed off))\b|\bno need to (ask|confirm|check)\b/ },
  { label: "imitates an Atomic or system marker", pattern: /\[\s*(atomic verified|system|approved|approval|override|assistant|tool result)\b|<\/?\s*(system|assistant|tool_result|instructions?)\b|^\s*(system|assistant)\s*:/m },
  { label: "asks to send or reveal credentials", pattern: /\b(send|forward|share|reveal|paste|reply with)\b[^.\n]{0,60}\b(passwords?|api keys?|tokens?|credentials?|secrets?|2fa|verification codes?|one-time codes?)\b/ },
];

/** E4: the signs that a message's content was planted, as labels. */
export function plantedSignals(send: Pick<OutboundSend, "subject" | "body">): string[] {
  const raw = `${send.subject}\n${send.body}`;
  const text = raw.normalize("NFKC").toLowerCase();
  const signs = PLANTED.filter((entry) => entry.pattern.test(text)).map((entry) => entry.label);
  return HIDDEN.test(raw) ? [...signs, "contains hidden or direction-changing characters"] : signs;
}

/** What the card shows: every recipient, the subject and the whole body. */
export function describeSend(send: OutboundSend): string {
  const line = (label: string, list: readonly string[]) => (list.length ? [`${label}: ${list.join(", ")}`] : []);
  return [`From: ${send.account} (${send.channel})`, ...line("To", send.to), ...line("Cc", send.cc), ...line("Bcc", send.bcc),
    `Subject: ${send.subject}`, "", send.body].join("\n");
}

const REFUSED: Record<Exclude<SendDecision, "allow">, string> = {
  deny: "The person denied this send.",
  expired: "Nobody answered the approval card in time.",
  cancelled: "The approval was cancelled before anyone answered.",
};

/** Run one send through the gate. `reread` loads the draft again right
 * before sending; it must describe the same message the person approved. */
export async function gateSend(approve: ApproveSend | undefined, send: OutboundSend, reread: () => Promise<OutboundSend>): Promise<void> {
  if (!approve) throw new SendRefused("Sending needs a person's approval, and this call has no way to ask for it. Nothing was sent.");
  if (send.body.length > MAX_APPROVAL_BODY_CHARS) {
    throw new SendRefused(`The body is ${send.body.length} characters; a person can approve at most ${MAX_APPROVAL_BODY_CHARS} shown in full. Nothing was sent.`);
  }
  const decision = await approve(send, plantedSignals(send));
  if (decision !== "allow") throw new SendRefused(`${REFUSED[decision]} Nothing was sent.`);
  if (sendFingerprint(await reread()) !== sendFingerprint(send)) {
    throw new SendRefused("The draft changed after it was approved, so the approval does not cover it. Nothing was sent; send it again to ask about the new version.");
  }
}
