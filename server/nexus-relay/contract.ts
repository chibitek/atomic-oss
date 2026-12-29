// Typed contract for Nexus Cross-Harness Relay Phase 1A MCP tools.
// Matches chibitek/nexus#305 (docs/NEXUS_RELAY_PHASE_1A.md) verbatim.
import { z } from "zod";

export const RELAY_ACK_REFUSAL_REASONS = [
  "message_not_found",
  "not_claimed",
  "not_lease_holder",
  "claim_token_mismatch",
  "lease_expired",
  "acked_by_another_install",
] as const;

export type RelayAckRefusalReason = (typeof RELAY_ACK_REFUSAL_REASONS)[number];

export function isRelayAckRefusalReason(value: unknown): value is RelayAckRefusalReason {
  return typeof value === "string" && (RELAY_ACK_REFUSAL_REASONS as readonly string[]).includes(value);
}

// ── Shared sub-schemas ────────────────────────────────────────────────────

export const relayPawRefSchema = z.object({
  path: z.string().min(1),
  version: z.union([z.number(), z.string()]).optional().nullable(),
});
export type RelayPawRef = z.infer<typeof relayPawRefSchema>;

export const relayFileRefSchema = z.object({
  file_id: z.string().min(1),
});
export type RelayFileRef = z.infer<typeof relayFileRefSchema>;

export const relayPrioritySchema = z.enum(["wake", "queue"]);
export type RelayPriority = z.infer<typeof relayPrioritySchema>;

export const relayScopeSchema = z.enum(["work", "personal"]);
export type RelayScope = z.infer<typeof relayScopeSchema>;

export const relayAckStatusInputSchema = z.enum(["read", "handled", "failed"]);
export type RelayAckStatusInput = z.infer<typeof relayAckStatusInputSchema>;

// ── relay_list_bots ───────────────────────────────────────────────────────

export const relayListBotsInputSchema = z.object({
  bot_id: z.string().optional(),
  harness_type: z.string().optional(),
  include_paused: z.boolean().optional(),
  register: z.object({
    client_bot_key: z.uuid().optional(),
    display_name: z.string().min(1),
    harness_type: z.string().min(1),
    wake_mode: z.string().optional(),
    privacy_scope: z.string().optional(),
  }).optional(),
  set_relay_enabled: z.object({
    bot_id: z.string().min(1),
    enabled: z.boolean(),
  }).optional(),
  private_proof: z.string().optional(),
});
export type RelayListBotsInput = z.infer<typeof relayListBotsInputSchema>;

export const relayBotEntrySchema = z.object({
  bot_id: z.string(),
  display_name: z.string().optional().default(""),
  harness_type: z.string().optional().default("unknown"),
  wake_mode: z.string().optional().nullable(),
  relay_enabled: z.boolean().optional().default(false),
  privacy_scope: z.string().optional().nullable(),
  last_seen_at: z.string().optional().nullable(),
  pair_policy: z.unknown().optional(),
  max_hops: z.number().optional().nullable(),
  paused: z.boolean().optional().default(false),
  paused_thread_ids: z.array(z.string()).optional().default([]),
});
export type RelayBotEntry = z.infer<typeof relayBotEntrySchema>;

export const relayListBotsOutputSchema = z.object({
  success: z.boolean(),
  privacy_boundary: z.unknown().optional(),
  registered: z.object({ bot_id: z.uuid(), created: z.boolean(), client_bot_key: z.uuid().optional() }).optional(),
  toggled: z.object({ bot_id: z.uuid(), relay_enabled: z.boolean() }).optional(),
  error: z.string().optional(),
  bots: z.array(relayBotEntrySchema).default([]),
});
export type RelayListBotsOutput = z.infer<typeof relayListBotsOutputSchema>;

// ── relay_send ────────────────────────────────────────────────────────────

export const relaySendInputSchema = z.object({
  from_bot: z.string().min(1),
  to_bot: z.string().min(1),
  body: z.string().min(1),
  thread_id: z.string().optional(),
  priority: relayPrioritySchema.optional(),
  scope: relayScopeSchema.optional(),
  paw_refs: z.array(relayPawRefSchema).optional(),
  file_refs: z.array(relayFileRefSchema).optional(),
  idempotency_key: z.string().optional(),
  private_proof: z.string().optional(),
});
export type RelaySendInput = z.infer<typeof relaySendInputSchema>;

export const relaySendOutputSchema = z.object({
  success: z.boolean(),
  message_id: z.string().optional().nullable(),
  thread_id: z.string().optional().nullable(),
  cursor: z.union([z.number(), z.string()]).optional().nullable(),
  delivery_state: z.string().optional().nullable(),
  approval_status: z.string().optional().nullable(),
  hop_count: z.number().optional().nullable(),
  priority: z.string().optional().nullable(),
  delivered_priority: z.string().optional().nullable(),
  duplicate: z.boolean().optional().default(false),
  reason: z.string().optional().nullable(),
  loop_breaker: z.unknown().optional(),
});
export type RelaySendOutput = z.infer<typeof relaySendOutputSchema>;

// ── relay_inbox ───────────────────────────────────────────────────────────

export const relayExtendLeaseSchema = z.object({
  message_id: z.string().min(1),
  claim_token: z.string().min(1),
});
export type RelayExtendLease = z.infer<typeof relayExtendLeaseSchema>;

export const relayInboxInputSchema = z.object({
  bot_id: z.string().min(1),
  install_id: z.string().min(1).optional(),
  consumer_install_id: z.string().min(1).optional(),
  cursor: z.union([z.number(), z.string()]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  thread_id: z.string().optional(),
  claim: z.boolean().optional(),
  lease_ttl_seconds: z.number().int().min(15).max(600).optional(),
  include_acked: z.boolean().optional(),
  extend_leases: z.array(relayExtendLeaseSchema).optional(),
  private_proof: z.string().optional(),
});
export type RelayInboxInput = z.infer<typeof relayInboxInputSchema>;

export const relayInboxMessageSchema = z.object({
  message_id: z.string(),
  cursor: z.union([z.number(), z.string()]),
  thread_id: z.string(),
  from_bot: z.union([z.string(), z.object({
    bot_id: z.string().min(1),
    display_name: z.string().optional(),
    harness_type: z.string().optional(),
  })]),
  from_harness: z.string().optional().nullable(),
  origin_harness: z.string().optional().nullable(),
  scope: z.string().optional().nullable(),
  priority: z.string().optional().default("queue"),
  hop_count: z.number().optional().default(0),
  body: z.string(),
  file_refs: z.array(relayFileRefSchema).optional().default([]),
  paw_refs: z.array(relayPawRefSchema).optional().default([]),
  approval_status: z.string().optional().nullable(),
  delivery_state: z.string().optional().nullable(),
  deliverable: z.boolean().optional().default(false),
  hold_reason: z.string().optional().nullable(),
  status: z.string().optional().nullable(),
  ack_status: z.string().optional().nullable(),
  sent_at: z.string().optional().nullable(),
  claimed_by_install_id: z.string().optional().nullable(),
  lease_expires_at: z.string().optional().nullable(),
  claim_token: z.string().optional().nullable(),
});
export type RelayInboxMessage = z.infer<typeof relayInboxMessageSchema>;

export const relayInboxOutputSchema = z.object({
  success: z.boolean(),
  bot_id: z.string(),
  claimed: z.boolean().optional().default(false),
  install_id: z.string().optional().nullable(),
  messages: z.array(relayInboxMessageSchema).default([]),
  next_cursor: z.union([z.number(), z.string()]).optional().nullable(),
  has_more: z.boolean().optional().default(false),
  extended_leases: z.unknown().optional(),
});
export type RelayInboxOutput = z.infer<typeof relayInboxOutputSchema>;

// ── relay_ack ─────────────────────────────────────────────────────────────

export const relayAckItemSchema = z.union([
  z.string().min(1),
  z.object({
    message_id: z.string().min(1),
    claim_token: z.string().min(1),
  }),
]);
export type RelayAckItem = z.infer<typeof relayAckItemSchema>;

export const relayAckInputSchema = z.object({
  bot_id: z.string().min(1),
  install_id: z.string().min(1),
  message_id: z.string().min(1).optional(),
  message_ids: z.array(relayAckItemSchema).max(50).optional(),
  claim_token: z.string().min(1),
  status: relayAckStatusInputSchema.optional(),
  note: z.string().optional(),
  private_proof: z.string().optional(),
});
export type RelayAckInput = z.infer<typeof relayAckInputSchema>;

export const relayAckResultEntrySchema = z.object({
  message_id: z.string(),
  result: z.enum(["acked", "already_acked", "refused"]),
  reason: z.string().optional().nullable(),
  status: z.string().optional().nullable(),
  ack_status: z.string().optional().nullable(),
  acked_at: z.string().optional().nullable(),
});
export type RelayAckResultEntry = z.infer<typeof relayAckResultEntrySchema>;

export const relayAckOutputSchema = z.object({
  success: z.boolean(),
  bot_id: z.string().optional(),
  install_id: z.string().optional(),
  results: z.array(relayAckResultEntrySchema).default([]),
});
export type RelayAckOutput = z.infer<typeof relayAckOutputSchema>;

// ── MCP tool payload parser ───────────────────────────────────────────────

/** Parse the JSON payload returned by a Nexus MCP tool call. Accepts either a
 * pre-parsed object (as returned by NexusClient.call) or an MCP content wrapper
 * ({ content: [{ type: "text", text: "{...}" }] }). */
export function extractRelayPayload(raw: unknown): unknown {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.content)) {
      const textItem = record.content.find(
        (item): item is { type: string; text: string } =>
          Boolean(item) && typeof item === "object" && (item as { type?: unknown }).type === "text" && typeof (item as { text?: unknown }).text === "string",
      );
      if (textItem) {
        try {
          return JSON.parse(textItem.text);
        } catch {
          return raw;
        }
      }
    }
  }
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw;
}

export function parseRelayListBotsOutput(raw: unknown): RelayListBotsOutput {
  return relayListBotsOutputSchema.parse(extractRelayPayload(raw));
}

export function parseRelaySendOutput(raw: unknown): RelaySendOutput {
  return relaySendOutputSchema.parse(extractRelayPayload(raw));
}

export function parseRelayInboxOutput(raw: unknown): RelayInboxOutput {
  return relayInboxOutputSchema.parse(extractRelayPayload(raw));
}

export function parseRelayAckOutput(raw: unknown): RelayAckOutput {
  return relayAckOutputSchema.parse(extractRelayPayload(raw));
}
