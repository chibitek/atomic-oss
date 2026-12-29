import assert from "node:assert/strict";
import test from "node:test";

import {
  desktopBundleSweepRoots,
  parseProcessTable,
  selectBundleProcesses,
  signalTargets,
  sweepBundleProcesses,
  sweepBundleProcessesSync,
  terminateProcesses,
  terminateProcessesSync,
} from "./bundle-process-sweep.mjs";

const RES = "/Applications/Atomic.app/Contents/Resources";
// The sweep reads a POSIX ps table and matches POSIX paths; on Windows it
// lists no processes at all, and these macOS fixtures do not resolve there.
const posixOnly = { skip: process.platform === "win32" && "POSIX ps sweep; Windows lists no processes" };
const roots = desktopBundleSweepRoots(RES, "darwin");

// Modelled on the 2026-09-25 stuck update: a detached agent-browser daemon
// (its own group, parent gone) with headless Chrome children, next to things
// that must never be touched.
const TABLE = `
    1     0     1 /sbin/launchd
  500     1   500 /Applications/Atomic.app/Contents/MacOS/Atomic
  510   500   500 /Applications/Atomic.app/Contents/Frameworks/Atomic Helper.app/Contents/MacOS/Atomic Helper server/index.js
  700     1   700 ${RES}/browser-engine/agent-browser --daemon
  701   700   700 ${RES}/browser-engine/chrome/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless
  702   701   700 ${RES}/browser-engine/chrome/chrome-headless-shell-mac-arm64/chrome-headless-shell --type=renderer
  800   510   510 ${RES}/browser-engine/agent-browser mcp --tools core
  900   899   899 /Applications/Atomic.app/Contents/Frameworks/Atomic Helper.app/Contents/MacOS/Atomic Helper ${RES}/server/mcp-server.js
  950     1   950 ${RES}/cua-driver serve --embedded
  951   500   500 ${RES}/cua-driver serve --embedded
  960     1   960 ${RES}/cua-driver-extra
  990     1   990 /Applications/Other.app/Contents/Resources/browser-engine/agent-browser --daemon
  991     1   991 ${RES}/browser-engine-old/agent-browser
garbage line
`;

test("parses ps rows, keeping paths with spaces intact", () => {
  const rows = parseProcessTable(TABLE);
  assert.equal(rows.length, 13);
  assert.deepEqual(rows.find((row) => row.pid === 900), {
    pid: 900, ppid: 899, pgid: 899,
    command: `/Applications/Atomic.app/Contents/Frameworks/Atomic Helper.app/Contents/MacOS/Atomic Helper ${RES}/server/mcp-server.js`,
  });
});

test("the quit sweep takes every browser-engine process of this bundle and nothing else", posixOnly, () => {
  const picked = selectBundleProcesses(parseProcessTable(TABLE), { roots: roots.browser, selfPid: 500 });
  assert.deepEqual(picked.map((row) => row.pid), [700, 701, 702, 800]);
});

test("the launch sweep takes only orphans: parent gone, from this bundle", posixOnly, () => {
  const picked = selectBundleProcesses(parseProcessTable(TABLE), { roots: roots.orphans, orphansOnly: true, selfPid: 500 });
  // 800 still has its server; 951 is the live cua-driver; 960/991 only share
  // a name prefix; mcp-server.js belongs to an external Claude Code session.
  assert.deepEqual(picked.map((row) => row.pid), [700, 950]);
});

test("never selects this process or pid 1, and no roots means nothing", () => {
  const rows = parseProcessTable(TABLE);
  assert.deepEqual(selectBundleProcesses(rows, { roots: [], selfPid: 500 }), []);
  const self = selectBundleProcesses(rows, { roots: roots.browser, selfPid: 700 });
  assert.ok(!self.some((row) => row.pid === 700));
});

test("groups are signalled only when their leader is ours and not our own group", posixOnly, () => {
  const rows = parseProcessTable(TABLE);
  const picked = selectBundleProcesses(rows, { roots: roots.browser, selfPid: 500 });
  // 700 leads its own group (covers 701, 702); 800 lives in the server's group 510.
  assert.deepEqual(signalTargets(picked, { selfPgid: 500 }), { groups: [700], pids: [800] });
  // Never the caller's own group, even if its leader matched.
  assert.deepEqual(signalTargets([{ pid: 42, ppid: 1, pgid: 42, command: "x" }], { selfPgid: 42 }), { groups: [], pids: [42] });
});

function fakeProcesses(pids, { ignoreTerm = [] } = {}) {
  const alive = new Set(pids);
  const groups = new Map();
  const signals = [];
  const kill = (target, signal) => {
    signals.push([target, signal]);
    const members = target < 0 ? (groups.get(-target) ?? []) : [target];
    if (signal === 0) {
      if (!members.some((pid) => alive.has(pid))) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      return true;
    }
    for (const pid of members) {
      if (signal === "SIGKILL" || !ignoreTerm.includes(pid)) alive.delete(pid);
    }
    return true;
  };
  return { alive, groups, signals, kill };
}

test("terminateProcesses: TERM the owned group, then KILL what ignored it", async () => {
  const rows = parseProcessTable(TABLE).filter((row) => [700, 701, 702, 800].includes(row.pid));
  const fake = fakeProcesses([700, 701, 702, 800], { ignoreTerm: [702] });
  fake.groups.set(700, [700, 701, 702]);
  const result = await terminateProcesses(rows, { kill: fake.kill, graceMs: 20, killWaitMs: 20, sleep: () => Promise.resolve(), selfPgid: 500 });
  assert.deepEqual(result.survivors, []);
  const sent = fake.signals.filter(([, signal]) => signal !== 0);
  assert.deepEqual(sent.slice(0, 2), [[-700, "SIGTERM"], [800, "SIGTERM"]]);
  assert.ok(sent.some(([target, signal]) => target === -700 && signal === "SIGKILL"));
  assert.ok(!sent.some(([target]) => target === -510 || target === -500));
});

test("terminateProcessesSync stops everything for exit handlers", () => {
  const rows = parseProcessTable(TABLE).filter((row) => [700, 701, 702].includes(row.pid));
  const fake = fakeProcesses([700, 701, 702], { ignoreTerm: [700] });
  fake.groups.set(700, [700, 701, 702]);
  const result = terminateProcessesSync(rows, { kill: fake.kill, graceMs: 10 });
  assert.deepEqual(result.survivors, []);
  assert.equal(fake.alive.size, 0);
});

test("sweeps list, select and terminate; failures never throw", posixOnly, async () => {
  const seen = [];
  const logs = [];
  const result = await sweepBundleProcesses({
    roots: roots.orphans,
    orphansOnly: true,
    selfPid: 500,
    list: async () => parseProcessTable(TABLE),
    terminate: async (targets, options) => {
      seen.push({ pids: targets.map((row) => row.pid), options });
      return { signalled: targets.map((row) => row.pid), survivors: [] };
    },
    log: (line) => logs.push(line),
    reason: "launch orphan sweep",
  });
  assert.deepEqual(seen, [{ pids: [700, 950], options: { selfPgid: 500 } }]);
  assert.deepEqual(result.signalled, [700, 950]);
  assert.match(logs[0], /launch orphan sweep: stopping 2 .*700:agent-browser.*950:cua-driver/);

  await assert.doesNotReject(sweepBundleProcesses({ roots: roots.browser, list: async () => { throw new Error("ps gone"); } }));
  let listed = false;
  await sweepBundleProcesses({ roots: [], list: async () => { listed = true; return []; } });
  assert.equal(listed, false);

  const sync = sweepBundleProcessesSync({
    roots: roots.browser,
    selfPid: 500,
    list: () => parseProcessTable(TABLE),
    terminate: (targets) => ({ signalled: targets.map((row) => row.pid), survivors: [] }),
  });
  assert.deepEqual(sync.signalled, [700, 701, 702, 800]);
});

test("desktop roots: browser engine everywhere, cua-driver on macOS", posixOnly, () => {
  assert.deepEqual(desktopBundleSweepRoots(null), { browser: [], cua: [], orphans: [] });
  assert.equal(desktopBundleSweepRoots(RES, "linux").cua.length, 0);
  assert.deepEqual(roots.cua, [{ path: `${RES}/cua-driver`, kind: "file" }]);
});
