import { Socket } from "node:net";

// Electron's bundled Undici 7 calls this optional network-priority hint
// outside the fetch rejection path. macOS may reject it on a reused socket.
// Keep the request running, matching nodejs/undici#5547 at the call boundary;
// remove when every shipped runtime includes that upstream fix.
export function installSocketQosCompatibility(prototype = Socket.prototype) {
  const original = prototype.setTypeOfService;
  if (typeof original !== "function") return;
  prototype.setTypeOfService = function (...args) {
    try { return original.apply(this, args); }
    catch (error) {
      if (error?.code !== "EINVAL" || error?.syscall !== "setTypeOfService") throw error;
      return this;
    }
  };
}

if (process.platform === "darwin") installSocketQosCompatibility();
