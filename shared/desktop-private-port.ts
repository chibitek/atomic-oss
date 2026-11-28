/** Electron utility-process port, absent in ordinary Node launches. It is
 * never supplied by an HTTP client or renderer message. */
export type UtilityParentPort = {
  on(event: "message", listener: (event: { data?: object }) => void): void;
  postMessage(message: object): void;
};
