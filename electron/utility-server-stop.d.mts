export declare const UTILITY_SERVER_SHUTDOWN_MESSAGE: "openmausbot:shutdown";
export declare const UTILITY_SERVER_STOP_TIMEOUT_MS: number;

export interface StoppableUtilityServer {
  postMessage(message: object): void;
  kill(): unknown;
}

export declare function createUtilityServerStop(options: {
  exits: WeakMap<object, Promise<unknown>>;
  platform?: NodeJS.Platform;
  defaultTimeoutMs?: number;
  hardKillWaitMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}): (proc: StoppableUtilityServer | null | undefined, timeoutMs?: number) => Promise<boolean>;
