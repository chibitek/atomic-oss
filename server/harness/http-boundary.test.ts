import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { crossSiteMutation, json, readBody, staticHeaders } from "./http.ts";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/static") {
      res.writeHead(200, staticHeaders("text/html"));
      res.end("<!doctype html>");
      return;
    }
    if (crossSiteMutation(req)) return json(res, 403, { error: "forbidden: cross-site request" });
    readBody(req).then(
      (body) => json(res, 200, { body }),
      (error: Error & { status?: number }) => json(res, error.status ?? 500, { error: error.message }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const post = (headers: Record<string, string>, body?: string) => fetch(`${base}/api/thing`, { method: "POST", headers, body });

describe("JSON bodies need a JSON content type", () => {
  it("refuses a text/plain body that happens to be JSON", async () => {
    const response = await post({ "content-type": "text/plain" }, JSON.stringify({ name: "x" }));
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "content-type must be application/json" });
  });

  it("refuses form and untyped bodies", async () => {
    expect((await post({ "content-type": "application/x-www-form-urlencoded" }, "{\"a\":1}")).status).toBe(415);
    expect((await post({ "content-type": "multipart/form-data; boundary=x" }, "{\"a\":1}")).status).toBe(415);
    expect((await fetch(`${base}/api/thing`, { method: "POST", body: new Blob(["{\"a\":1}"]) })).status).toBe(415);
  });

  it("accepts application/json, with or without parameters", async () => {
    const plain = await post({ "content-type": "application/json" }, JSON.stringify({ name: "x" }));
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ body: { name: "x" } });
    expect((await post({ "content-type": "Application/JSON; charset=utf-8" }, "{}")).status).toBe(200);
    expect((await post({ "content-type": "application/merge-patch+json" }, "{}")).status).toBe(200);
  });

  it("still accepts a mutation with no body and no content type", async () => {
    const response = await fetch(`${base}/api/thing`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ body: {} });
  });
});

describe("mutations started by another site", () => {
  const jsonType = { "content-type": "application/json" };

  it("refuses Sec-Fetch-Site: cross-site and lets a client without the header through", async () => {
    expect((await post({ ...jsonType, "sec-fetch-site": "cross-site" }, "{}")).status).toBe(403);
    expect((await post(jsonType, "{}")).status).toBe(200);
  });

  it("lets the app's own page and a typed address through", async () => {
    expect((await post({ ...jsonType, "sec-fetch-site": "same-origin", origin: base }, "{}")).status).toBe(200);
    expect((await post({ ...jsonType, "sec-fetch-site": "none" }, "{}")).status).toBe(200);
  });

  const request = (method: string, headers: Record<string, string>) => ({ method, headers }) as unknown as IncomingMessage;

  it("refuses a same-site page on another port, and one with no usable origin", () => {
    const sameSite = { "sec-fetch-site": "same-site", host: "localhost:8799" };
    expect(crossSiteMutation(request("POST", { ...sameSite, origin: "http://localhost:3000" }))).toBe(true);
    expect(crossSiteMutation(request("DELETE", { ...sameSite, origin: "null" }))).toBe(true);
    expect(crossSiteMutation(request("PATCH", sameSite))).toBe(true);
    expect(crossSiteMutation(request("POST", { ...sameSite, origin: "http://localhost:8799" }))).toBe(false);
  });

  it("allows a sibling host on the same port and treats default ports as equal", () => {
    const sibling = { "sec-fetch-site": "same-site", host: "team.example.com" };
    expect(crossSiteMutation(request("POST", { ...sibling, origin: "https://app.example.com" }))).toBe(false);
    expect(crossSiteMutation(request("POST", { ...sibling, host: "team.example.com:443", origin: "https://app.example.com" }))).toBe(false);
    expect(crossSiteMutation(request("POST", { ...sibling, origin: "https://app.example.com:8443" }))).toBe(true);
  });

  it("never refuses a read", () => {
    expect(crossSiteMutation(request("GET", { "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(crossSiteMutation(request("HEAD", { "sec-fetch-site": "cross-site" }))).toBe(false);
  });
});

describe("default security headers", () => {
  it("marks JSON responses nosniff", async () => {
    const response = await post({ "content-type": "application/json" }, "{}");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("marks static responses nosniff, unframeable by other sites and referrer-free", async () => {
    const response = await fetch(`${base}/static`);
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toBeNull();
  });
});
