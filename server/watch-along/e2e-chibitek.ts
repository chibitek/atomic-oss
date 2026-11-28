// Watch-Along's e2e servers sign in as a Chibitek account through the Stiki
// test seam (server/team-rooms/host.ts installTestSession), which only takes
// effect with a loopback rooms URL. Port 9 (discard) has nothing behind it.
export const CHIBITEK_SIGNED_IN = {
  ATOMIC_ROOMS_URL: "http://127.0.0.1:9",
  OMB_TEST_STIKI_SESSION: JSON.stringify({ token: "test", userId: "watch-along-e2e", name: "Watch-Along", orgId: "chibitek", orgName: "Chibitek" }),
};
