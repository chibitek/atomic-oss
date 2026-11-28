import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { installSocketQosCompatibility } from "./socket-qos.mjs";

test("only unsupported socket priority is ignored; other errors still propagate", () => {
  let error;
  const socket = { setTypeOfService(value) { if (error) throw error; return [this, value]; } };
  installSocketQosCompatibility(socket);
  assert.deepEqual(socket.setTypeOfService(16), [socket, 16]);
  error = Object.assign(new Error("setTypeOfService EINVAL"), { code: "EINVAL", syscall: "setTypeOfService" });
  assert.equal(socket.setTypeOfService(0), socket);
  for (const next of [Object.assign(new Error("denied"), { code: "EACCES", syscall: "setTypeOfService" }), Object.assign(new Error("invalid"), { code: "EINVAL", syscall: "write" }), new Error("unknown")]) {
    error = next;
    assert.throws(() => socket.setTypeOfService(0), next);
  }
  assert.doesNotThrow(() => installSocketQosCompatibility({}));
});

test("fetch finishes on reused sockets when the priority hint throws EINVAL", async () => {
  // The child owns its server so spawnSync never blocks the responding loop.
  const shim = fileURLToPath(new URL("./socket-qos.mjs", import.meta.url));
  const script = `
    const { Socket } = require('node:net');
    let calls = 0;
    Socket.prototype.setTypeOfService = function () {
      calls++;
      throw Object.assign(new Error('setTypeOfService EINVAL'), { code: 'EINVAL', syscall: 'setTypeOfService' });
    };
    // Force the affected call boundary even on newer Node versions that skip it.
    const write = Socket.prototype.write;
    Socket.prototype.write = function (...args) { this.setTypeOfService(0); return write.apply(this, args); };
    const { installSocketQosCompatibility } = require(${JSON.stringify(shim)});
    if (process.platform !== 'darwin') installSocketQosCompatibility();
    const http = require('node:http');
    const listener = http.createServer((req, res) => res.end('backup bytes'));
    listener.listen(0, '127.0.0.1', async () => {
      try {
        for (let i = 0; i < 3; i++) {
          const response = await fetch('http://127.0.0.1:' + listener.address().port);
          require('node:assert/strict').equal(await response.text(), 'backup bytes');
        }
        require('node:assert/strict').ok(calls > 0);
      } catch (error) { console.error(error); process.exitCode = 1; }
      finally { listener.closeAllConnections(); listener.close(); }
    });`;
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 15_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
