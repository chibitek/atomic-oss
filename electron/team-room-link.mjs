// Team Room invite deep links (docs/chibitek/team-room-plan.md, Section 2):
// chibi://join/<token> opens the join preview. The token is the only thing
// taken from the link; the renderer asks the rooms backend about it, and
// joining still needs the Chibitek sign-in.
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The invite link to preview, or null when the value is not one. */
export function teamRoomJoinLinkFromDeepLink(rawValue) {
  let link;
  try {
    link = new URL(String(rawValue));
  } catch {
    return null;
  }
  if (link.protocol !== "chibi:" || link.hostname !== "join") return null;
  const token = link.pathname.replace(/^\/+/, "").split("/")[0] ?? "";
  return TOKEN.test(token) ? `https://auth.example.invalid/atomic/join/${token}` : null;
}

export function teamRoomJoinLinkFromCommandLine(argv) {
  for (const value of argv) {
    const parsed = teamRoomJoinLinkFromDeepLink(value);
    if (parsed) return parsed;
  }
  return null;
}
