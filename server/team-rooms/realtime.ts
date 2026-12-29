// A minimal Supabase Realtime client (Phoenix protocol over the global
// WebSocket in Node 24): one channel with postgres_changes for the room
// tables. Realtime applies RLS per subscriber, so this install hears only
// rows of rooms its person is in. Messages are also resumed by `seq` on every
// (re)connect by the service, so a dropped socket never loses a message.

export const REALTIME_TABLES = ["room_messages", "room_turns", "room_approvals", "room_members", "room_bots", "rooms"] as const;
export type RealtimeTable = typeof REALTIME_TABLES[number];

export interface RealtimeChange {
  table: RealtimeTable;
  type: "INSERT" | "UPDATE" | "DELETE";
  record: Record<string, unknown> | null;
}

export interface RealtimeOptions {
  url: string;
  key: string;
  token: () => Promise<string>;
  onChange: (change: RealtimeChange) => void;
  onStatus?: (connected: boolean) => void;
  WebSocketImpl?: typeof WebSocket;
}

const HEARTBEAT_MS = 25_000;
const MAX_BACKOFF_MS = 60_000;

export class RoomsRealtime {
  private socket: WebSocket | null = null;
  private ref = 0;
  private generation = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private backoff = 1_000;
  private stopped = true;
  private topic = "realtime:atomic-rooms";

  private readonly options: RealtimeOptions;

  constructor(options: RealtimeOptions) {
    this.options = options;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.generation += 1;
    void this.connect(this.generation);
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    if (this.retry) clearTimeout(this.retry);
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.retry = null;
    this.heartbeat = null;
    const socket = this.socket;
    this.socket = null;
    try { socket?.close(); } catch { /* already closed */ }
  }

  /** Push a refreshed rooms token to the live channel. */
  async refreshToken(): Promise<void> {
    const socket = this.socket;
    const gen = this.generation;
    if (!socket || socket.readyState !== 1) return;
    const accessToken = await this.options.token();
    if (this.stopped || gen !== this.generation || this.socket !== socket || socket.readyState !== 1) return;
    this.send({ topic: this.topic, event: "access_token", payload: { access_token: accessToken } });
  }

  private nextRef(): string {
    this.ref += 1;
    return String(this.ref);
  }

  private send(message: Record<string, unknown>): void {
    try { this.socket?.send(JSON.stringify({ ref: this.nextRef(), ...message })); } catch { /* reconnect handles it */ }
  }

  private async connect(gen: number): Promise<void> {
    if (this.stopped || gen !== this.generation) return;
    let token: string;
    try {
      token = await this.options.token();
    } catch {
      if (!this.stopped && gen === this.generation) this.schedule(gen);
      return;
    }
    if (this.stopped || gen !== this.generation) return;
    const Impl = this.options.WebSocketImpl ?? globalThis.WebSocket;
    if (!Impl) return;
    const wsUrl = `${this.options.url.replace(/^http/, "ws")}/realtime/v1/websocket?apikey=${encodeURIComponent(this.options.key)}&vsn=1.0.0`;
    let socket: WebSocket;
    try {
      socket = new Impl(wsUrl);
    } catch {
      if (!this.stopped && gen === this.generation) this.schedule(gen);
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.stopped || gen !== this.generation || this.socket !== socket) {
        try { socket.close(); } catch { /* already closed */ }
        return;
      }
      const joinRef = this.nextRef();
      socket.send(JSON.stringify({
        topic: this.topic, event: "phx_join", ref: joinRef, join_ref: joinRef,
        payload: {
          config: {
            broadcast: { self: false }, presence: { key: "" }, private: false,
            postgres_changes: REALTIME_TABLES.map((table) => ({ event: "*", schema: "public", table })),
          },
          access_token: token,
        },
      }));
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = setInterval(() => this.send({ topic: "phoenix", event: "heartbeat", payload: {} }), HEARTBEAT_MS);
      (this.heartbeat as { unref?: () => void }).unref?.();
    };
    socket.onmessage = (event) => {
      if (this.stopped || gen !== this.generation || this.socket !== socket) return;
      this.receive(String(event.data));
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      this.socket = null;
      this.options.onStatus?.(false);
      if (!this.stopped && gen === this.generation) this.schedule(gen);
    };
    socket.onerror = () => { try { socket.close(); } catch { /* closing */ } };
  }

  private schedule(gen: number): void {
    if (this.stopped || gen !== this.generation || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      void this.connect(gen);
    }, this.backoff);
    (this.retry as { unref?: () => void }).unref?.();
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  private receive(raw: string): void {
    let message: { event?: string; topic?: string; payload?: Record<string, unknown> };
    try { message = JSON.parse(raw); } catch { return; }
    if (message.topic !== this.topic) return;
    if (message.event === "phx_reply") {
      const status = message.payload?.status;
      if (status === "ok") {
        this.backoff = 1_000;
        this.options.onStatus?.(true);
      } else if (status === "error") {
        try { this.socket?.close(); } catch { /* reconnect */ }
      }
      return;
    }
    if (message.event === "system" && message.payload?.status === "error") {
      try { this.socket?.close(); } catch { /* reconnect */ }
      return;
    }
    if (message.event !== "postgres_changes") return;
    const data = message.payload?.data as Record<string, unknown> | undefined;
    if (!data) return;
    const table = data.table as RealtimeTable;
    if (!(REALTIME_TABLES as readonly string[]).includes(table)) return;
    const type = data.type as RealtimeChange["type"];
    const record = (type === "DELETE" ? data.old_record : data.record) as Record<string, unknown> | undefined;
    this.options.onChange({ table, type, record: record ?? null });
  }
}
