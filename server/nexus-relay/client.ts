import { NexusUnavailableError, type NexusToolClient } from "../nexus-memory/client.ts";
import {
  parseRelayAckOutput,
  parseRelayInboxOutput,
  parseRelayListBotsOutput,
  parseRelaySendOutput,
  relayAckInputSchema,
  relayInboxInputSchema,
  relayListBotsInputSchema,
  relaySendInputSchema,
  type RelayAckInput,
  type RelayAckOutput,
  type RelayInboxInput,
  type RelayInboxOutput,
  type RelayListBotsInput,
  type RelayListBotsOutput,
  type RelaySendInput,
  type RelaySendOutput,
} from "./contract.ts";

export interface NexusRelayClient {
  listBots(input?: RelayListBotsInput, timeoutMs?: number): Promise<RelayListBotsOutput>;
  send(input: RelaySendInput, timeoutMs?: number): Promise<RelaySendOutput>;
  inbox(input: RelayInboxInput, timeoutMs?: number): Promise<RelayInboxOutput>;
  ack(input: RelayAckInput, timeoutMs?: number): Promise<RelayAckOutput>;
}

export interface NexusRelayClientOptions {
  /** Returns Atomic's shared Nexus MCP client (with Stiki auth + backoff). */
  getClient: () => NexusToolClient | null;
  /** Called right after a local relay_send succeeds to trigger an immediate poll. */
  onAfterSend?: () => void;
  defaultTimeoutMs?: number;
}

const DEFAULT_RELAY_TIMEOUT_MS = 15_000;

export function createNexusRelayClient(opts: NexusRelayClientOptions): NexusRelayClient {
  const timeout = (override?: number) => override ?? opts.defaultTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;

  const callTool = async (tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<unknown> => {
    const client = opts.getClient();
    if (!client) {
      throw new NexusUnavailableError("Nexus MCP client is not configured or unavailable", "unreachable");
    }
    return client.call(tool, args, timeout(timeoutMs));
  };

  return {
    async listBots(input = {}, timeoutMs) {
      const validated = relayListBotsInputSchema.parse(input);
      const raw = await callTool("relay_list_bots", validated as Record<string, unknown>, timeoutMs);
      return parseRelayListBotsOutput(raw);
    },

    async send(input, timeoutMs) {
      const validated = relaySendInputSchema.parse(input);
      const raw = await callTool("relay_send", validated as Record<string, unknown>, timeoutMs);
      const parsed = parseRelaySendOutput(raw);
      if (parsed.success) {
        opts.onAfterSend?.();
      }
      return parsed;
    },

    async inbox(input, timeoutMs) {
      const validated = relayInboxInputSchema.parse(input);
      const raw = await callTool("relay_inbox", validated as Record<string, unknown>, timeoutMs);
      return parseRelayInboxOutput(raw);
    },

    async ack(input, timeoutMs) {
      const validated = relayAckInputSchema.parse(input);
      const raw = await callTool("relay_ack", validated as Record<string, unknown>, timeoutMs);
      return parseRelayAckOutput(raw);
    },
  };
}
