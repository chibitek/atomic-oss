// Extracted so the timeout behavior can carry a regression test without
// booting Electron (see electron/server-boot-probe.mjs for the same reasoning).
//
// Every other fetch to a forked child's HTTP port in this repo bounds the
// request with AbortSignal.timeout (electron/server-boot-probe.mjs,
// scripts/smoke-phone-relay-auth.cjs, scripts/smoke-packaged-server.mjs,
// server/index.ts, etc). A child that accepts the connection but never
// answers must fail fast, not hang the caller forever.
function createJsonApi(baseUrl, { timeoutMs = 15_000, fetchImpl = fetch } = {}) {
  return async function api(path, method = "GET", body, headers = {}) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, body: await response.json() };
  };
}

module.exports = { createJsonApi };
