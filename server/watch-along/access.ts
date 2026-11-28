// Who counts as "Chibitek-signed-in" for Watch-Along (spec decision 6 and
// decision 13): the people the public transcript page and its app client
// path are on for by default, and the people who see Watch-Along at all.
//
// Decided by the lead on Oct 13, 2026, for Erick to confirm: either this
// computer is enrolled in Chibitek's organization (the verified enrollment
// the Electron parent hands the server over its private port, the same
// identity Nexus writes as), or a verified Stiki session belongs to a
// Chibitek account. A client organization's enrollment or Stiki account does
// not count, an email address the person typed never counts, and anything
// missing or odd answers no.

/** The enrolled organization, as the desktop parent sent it. */
export interface EnrollmentIdentity {
  portalOrigin: string;
  organizationId: string;
  organizationName: string;
}

export interface AccessInputs {
  enrollment: EnrollmentIdentity | null | undefined;
  /** The organization the current desktop policy names, when its Admin sends one. */
  policy: { organizationId: string; organizationName: string } | null | undefined;
  /** The verified Stiki identity's organization (`org_name` in the token). */
  stiki: { orgId: string | null; orgName: string | null } | null | undefined;
}

export type AccessVia = "organization" | "chibitek-account";

export interface WatchAlongAccess {
  allowed: boolean;
  via: AccessVia | null;
}

/** "Chibitek", "Chibitek, Inc." and "CHIBITEK INC" are Chibitek; "Chibitek
 * Client Co" and "Not Chibitek" are not. */
export function isChibitekName(name: string | null | undefined): boolean {
  if (typeof name !== "string") return false;
  const words = name.toLowerCase().replace(/[.,]/g, " ").split(/\s+/).filter(Boolean);
  if (words.at(-1) === "inc" || words.at(-1) === "incorporated") words.pop();
  return words.length === 1 && words[0] === "chibitek";
}

/** An enrollment from a real Admin portal: https, not a loopback fixture. */
function verifiedPortal(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.origin === origin;
  } catch {
    return false;
  }
}

export function watchAlongAccess({ enrollment, policy, stiki }: AccessInputs): WatchAlongAccess {
  if (enrollment && verifiedPortal(enrollment.portalOrigin) && isChibitekName(enrollment.organizationName)) {
    // A policy, when there is one, must come from the same organization.
    if (!policy || (policy.organizationId === enrollment.organizationId && isChibitekName(policy.organizationName))) {
      return { allowed: true, via: "organization" };
    }
  }
  if (stiki?.orgId && isChibitekName(stiki.orgName)) return { allowed: true, via: "chibitek-account" };
  return { allowed: false, via: null };
}
