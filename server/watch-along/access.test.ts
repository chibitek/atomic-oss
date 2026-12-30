import { describe, expect, it } from "vitest";

import { isChibitekName, watchAlongAccess } from "./access.ts";

const CHIBITEK = { portalOrigin: "https://admin.example.com", organizationId: "11111111-1111-4111-8111-111111111111", organizationName: "Chibitek" };
const CLIENT = { ...CHIBITEK, organizationId: "22222222-2222-4222-8222-222222222222", organizationName: "Moveen" };
const none = { enrollment: null, policy: null, stiki: null };

describe("isChibitekName", () => {
  it("takes Chibitek with or without Inc., in any case", () => {
    for (const name of ["Chibitek", "chibitek", "Chibitek, Inc.", "CHIBITEK INC", " Chibitek "]) expect(isChibitekName(name), name).toBe(true);
  });

  it("refuses every other name", () => {
    for (const name of ["Chibitek Client Co", "Not Chibitek", "Chibitek, Inc. Partner", "Chibi", "", null, undefined]) expect(isChibitekName(name), String(name)).toBe(false);
  });
});

describe("watchAlongAccess", () => {
  it("is off with nothing to go on", () => {
    expect(watchAlongAccess(none)).toEqual({ allowed: false, via: null });
  });

  it("is on for a computer enrolled in Chibitek's organization", () => {
    expect(watchAlongAccess({ ...none, enrollment: CHIBITEK })).toEqual({ allowed: true, via: "organization" });
    expect(watchAlongAccess({ ...none, enrollment: CHIBITEK, policy: { organizationId: CHIBITEK.organizationId, organizationName: "Chibitek" } }).allowed).toBe(true);
  });

  it("is off for a client organization's enrollment", () => {
    expect(watchAlongAccess({ ...none, enrollment: CLIENT })).toEqual({ allowed: false, via: null });
  });

  it("is off when the policy names a different organization than the enrollment", () => {
    expect(watchAlongAccess({ ...none, enrollment: CHIBITEK, policy: { organizationId: CLIENT.organizationId, organizationName: "Chibitek" } }).allowed).toBe(false);
    expect(watchAlongAccess({ ...none, enrollment: CHIBITEK, policy: { organizationId: CHIBITEK.organizationId, organizationName: "Moveen" } }).allowed).toBe(false);
  });

  it("is off for a loopback or plain http Admin, which only fixtures use", () => {
    for (const portalOrigin of ["http://127.0.0.1:4100", "https://localhost:4100", "http://admin.example.com", "not a url", "https://admin.example.com/path"]) {
      expect(watchAlongAccess({ ...none, enrollment: { ...CHIBITEK, portalOrigin } }).allowed, portalOrigin).toBe(false);
    }
  });

  it("is on for a verified Stiki session in Chibitek's organization, and off for a client's", () => {
    expect(watchAlongAccess({ ...none, stiki: { orgId: "org-1", orgName: "Chibitek" } })).toEqual({ allowed: true, via: "chibitek-account" });
    expect(watchAlongAccess({ ...none, stiki: { orgId: "org-2", orgName: "Moveen" } }).allowed).toBe(false);
    expect(watchAlongAccess({ ...none, stiki: { orgId: null, orgName: "Chibitek" } }).allowed).toBe(false);
  });
});
