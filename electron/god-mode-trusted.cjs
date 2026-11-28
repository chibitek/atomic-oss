"use strict";

// GOD MODE over the private Electron -> embedded server utilityProcess port.
// Turning it on walks the server's durable journal through
// set -> confirm -> finalize -> commit; it is live only after the server
// answers the commit. Turning it off is one message. A lost or corrupt reply
// to a turn-on request may still have reached the server, so it is revoked on
// the same ordered port before the failure is reported (see
// approval-trusted-mode.cjs, whose handshake this mirrors).

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RESULT_TYPES = new Set([
  "god-mode-result",
  "god-mode-confirm-result",
  "god-mode-finalize-result",
  "god-mode-commit-result",
]);

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function godModeRequest(requestId, enabled) {
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) {
    throw new Error("invalid GOD MODE request id");
  }
  if (typeof enabled !== "boolean") throw new Error("invalid GOD MODE selection");
  return { type: "god-mode-set", requestId, enabled };
}

function godModeStep(type, requestId) {
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) {
    throw new Error("invalid GOD MODE confirmation id");
  }
  return { type, requestId };
}

function resultError(message, fallback) {
  const error = typeof message.error === "string" ? message.error.trim() : "";
  return (error || fallback).slice(0, 300);
}

/** One-shot request/response coordinator. The process object is part of the
 * correlation key, so a stale or replacement child cannot answer another
 * child's grant. */
function createTrustedGodModeCoordinator({ randomId, timeoutMs = 10_000 } = {}) {
  if (typeof randomId !== "function") throw new Error("GOD MODE request id generator is unavailable");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new Error("invalid GOD MODE request timeout");
  }
  const pending = new Map();
  const usedRequestIds = new Set();
  let latestRequestId = null;

  function settle(requestId, action) {
    const request = pending.get(requestId);
    if (!request) return false;
    pending.delete(requestId);
    clearTimeout(request.timer);
    action(request);
    return true;
  }

  function request(proc, enabled) {
    let message;
    try {
      message = godModeRequest(randomId(), enabled);
      if (usedRequestIds.has(message.requestId)) throw new Error("GOD MODE request id was reused");
      usedRequestIds.add(message.requestId);
    } catch (error) {
      return Promise.reject(error);
    }
    if (!proc || typeof proc.postMessage !== "function") {
      return Promise.reject(new Error("The embedded bot server is unavailable"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        failAmbiguously(message.requestId, new Error("The embedded bot server did not answer the GOD MODE request"));
      }, timeoutMs);
      timer.unref?.();
      pending.set(message.requestId, { proc, enabled, resolve, reject, timer, posted: false, phase: "setting" });
      try {
        proc.postMessage(message);
        const waiting = pending.get(message.requestId);
        if (waiting) waiting.posted = true;
        latestRequestId = message.requestId;
      } catch (error) {
        settle(message.requestId, ({ reject: rejectPending }) => {
          rejectPending(error instanceof Error ? error : new Error(String(error)));
        });
      }
    });
  }

  /** A turn-on request that crossed postMessage may already be durable. Turn
   * GOD MODE off before surfacing the failure, unless a newer selection has
   * been sent since (that one wins). */
  function failAmbiguously(requestId, error) {
    settle(requestId, (waiting) => {
      if (!waiting.posted || !waiting.enabled || latestRequestId !== requestId) {
        waiting.reject(error);
        return;
      }
      request(waiting.proc, false).then(
        () => waiting.reject(error),
        (recoveryError) => waiting.reject(new Error(
          `${error.message}; GOD MODE could not be turned back off: ${
            recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
          }`,
        )),
      );
    });
  }

  function advance(requestId, waiting, phase, type) {
    try {
      waiting.phase = phase;
      waiting.proc.postMessage(godModeStep(type, requestId));
    } catch (error) {
      failAmbiguously(requestId, error instanceof Error ? error : new Error(String(error)));
    }
  }

  function receive(proc, rawMessage) {
    const message = rawMessage?.data ?? rawMessage;
    if (!plainObject(message) || !RESULT_TYPES.has(message.type)) return false;
    const requestId = typeof message.requestId === "string" ? message.requestId : "";
    const waiting = pending.get(requestId);
    const expectedPhase = {
      "god-mode-result": "setting",
      "god-mode-confirm-result": "confirming",
      "god-mode-finalize-result": "finalizing",
      "god-mode-commit-result": "committing",
    }[message.type];
    // Still our protocol when late, duplicated or from another child:
    // consume it, but never let it cross processes or phases.
    if (!waiting || waiting.proc !== proc || waiting.phase !== expectedPhase) return true;
    if (typeof message.ok !== "boolean") {
      failAmbiguously(requestId, new Error("invalid GOD MODE handshake result"));
      return true;
    }
    if (!message.ok) {
      settle(requestId, ({ reject }) => reject(new Error(resultError(message, "GOD MODE could not be changed"))));
      return true;
    }
    if (message.type === "god-mode-result") {
      if (!waiting.enabled) {
        if (message.godMode !== false) {
          failAmbiguously(requestId, new Error("GOD MODE result did not match the request"));
        } else settle(requestId, ({ resolve }) => resolve({ godMode: false }));
        return true;
      }
      // Already on: nothing to confirm.
      if (message.godMode === true) {
        settle(requestId, ({ resolve }) => resolve({ godMode: true }));
        return true;
      }
      if (message.godMode !== false) {
        failAmbiguously(requestId, new Error("GOD MODE result did not match the request"));
        return true;
      }
      advance(requestId, waiting, "confirming", "god-mode-confirm");
      return true;
    }
    if (message.type === "god-mode-confirm-result") {
      advance(requestId, waiting, "finalizing", "god-mode-finalize");
      return true;
    }
    if (message.type === "god-mode-finalize-result") {
      advance(requestId, waiting, "committing", "god-mode-commit");
      return true;
    }
    if (message.godMode !== true) {
      failAmbiguously(requestId, new Error("GOD MODE was not committed"));
      return true;
    }
    settle(requestId, ({ resolve }) => resolve({ godMode: true }));
    return true;
  }

  function rejectProcess(proc, reason = "The embedded bot server stopped") {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    for (const [requestId, waiting] of pending) {
      if (waiting.proc !== proc) continue;
      settle(requestId, ({ reject }) => reject(error));
    }
  }

  return { request, receive, rejectProcess };
}

module.exports = {
  createTrustedGodModeCoordinator,
  godModeRequest,
};
