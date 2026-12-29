// Shared file-link settings. This widens message downloads only, never bot tools.
import { readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { Store } from "./store.ts";
import type { MessageFileAccess } from "./message-file.ts";
import { isRestricted } from "./bot-visibility.ts";
import { PASS, type RouteHandler } from "./routes/table.ts";

const rootsSchema = z.array(z.string().trim().min(1).max(4096).refine(path => !/[\0\r\n]/.test(path))).max(32);
const inside = (root: string, path: string) => {
  const suffix = relative(root, path);
  return suffix === "" || (suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix));
};

export function sharedDeliverableAccess(settings: SharedDeliverables, options: {
  dataDir: string; pawRoot: string; store: Store; senderId?: string;
  /** The computer's owner, who may also open teammates' task files. */
  ownerViewer?: boolean;
  canSeeBot: (id: string) => boolean;
  canSeeGroup: (id: string) => boolean;
}): MessageFileAccess {
  const { dataDir, pawRoot, store, senderId, canSeeBot, canSeeGroup } = options;
  const botRoots = (id: string, cwd?: string) => [
    join(dataDir, "workspaces", id), join(dataDir, "task-workspaces", id), join(dataDir, "bots", id),
    ...(cwd ? [cwd] : []), ...store.tasks(id).flatMap(task => task.cwd ? [task.cwd] : []),
  ];
  const personal = [join(pawRoot, "me", "personal"),
    join(settings.home, "workspace", "PAW", "me", "personal")];
  const protectedBots = store.bots.filter(bot => bot.personal === true || isRestricted(bot.visibility) || !canSeeBot(bot.id));
  const protectedBotIds = new Set(protectedBots.map(bot => bot.id));
  const protectedRooms = store.groups.filter(group => isRestricted(group.audienceFloor) ||
    !canSeeGroup(group.id) || group.memberIds.some(id => protectedBotIds.has(id)));
  const roomRoots = protectedRooms.flatMap(group => [group.cwd, group.pinnedCwd,
    ...store.groupTasks(group.id).map(task => task.pinnedCwd),
  ].filter((path): path is string => typeof path === "string" && path.length > 0));
  // A bot often links the original a teammate made for it, or one
  // from another of its own chats. The computer's owner can open those task files. A teammate's memory (workspaces/) and
  // settings (bots/) stay out, and so does every protected bot or room.
  const teammates = options.ownerViewer ? store.bots.filter(bot => !protectedBotIds.has(bot.id)) : [];
  const privateRoots = [...personal, ...protectedBots.flatMap(bot => botRoots(bot.id, bot.cwd)), ...roomRoots];
  return {
    teamRoots: teammates.map(bot => join(dataDir, "task-workspaces", bot.id)),
    teamBlockedRoots: privateRoots,
    sharedRoots: settings.current(),
    sharedRootBoundaries: [join(settings.home, "workspace")],
    sharedBlockedRoots: [dataDir, ...privateRoots],
    blockedRoots: [
      ...(store.bot(senderId ?? "")?.personal === true ? [] : personal),
      ...protectedBots.filter(bot => bot.id !== senderId).flatMap(bot => botRoots(bot.id, bot.cwd)),
    ],
  };
}

/** Email workspace members, assistants and service loopback are not the machine owner. */
export function sharedDeliverablesOwner(auth: RequestAuth): boolean {
  return auth.scopes.includes("admin") && (auth.kind === "loopback" ? auth.trust !== "service"
    : auth.kind === "session" && !auth.session.email && !auth.session.userId);
}

export class SharedDeliverables {
  private readonly file: string;
  private roots: string[];
  readonly home: string;

  constructor(dataDir: string, home = homedir()) {
    this.home = home;
    this.file = join(dataDir, "shared-deliverables.json");
    try {
      this.roots = rootsSchema.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      this.roots = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? [join(home, "workspace", "Reports"), join(home, "workspace", "Atomic")] : [];
    }
  }

  current(): string[] { return [...this.roots]; }

  async save(input: unknown, blockedRoots: readonly string[]): Promise<void> {
    const roots = rootsSchema.parse(input);
    const canonicalBlocked = await Promise.all(blockedRoots.map(async path => {
      try { return await realpath(path); } catch { return resolve(path); }
    }));
    const workspace = await realpath(join(this.home, "workspace")).catch(() => resolve(this.home, "workspace"));
    const next: string[] = [];
    for (const raw of roots) {
      const path = raw.startsWith("~/") ? join(this.home, raw.slice(2)) : raw;
      if (!isAbsolute(path)) throw new Error("Use an absolute folder path.");
      const canonical = await realpath(path);
      if (!(await stat(canonical)).isDirectory()) throw new Error("Choose a folder.");
      if (inside(canonical, workspace) || canonicalBlocked.some(root => inside(root, canonical))) {
        throw new Error("Choose a deliverable folder, not the workspace or a private folder.");
      }
      next.push(canonical);
    }
    const unique = [...new Set(next)];
    writeFileAtomic(this.file, JSON.stringify(unique, null, 2) + "\n", { mode: 0o600 });
    this.roots = unique;
  }
}

export function createSharedDeliverablesRoutes(settings: SharedDeliverables, blockedRoots: () => readonly string[]): RouteHandler {
  return async ({ path, method, auth, req, res, json, readBody }) => {
    if (path !== "/api/shared-deliverables") return PASS;
    if (!sharedDeliverablesOwner(auth)) return json(res, 403, { error: "Only the computer owner can manage shared deliverable folders." });
    if (method === "GET") return json(res, 200, { roots: settings.current() });
    if (method !== "PUT") return json(res, 405, { error: "Use GET or PUT." });
    try {
      const body = await readBody(req);
      await settings.save(body.roots, blockedRoots());
      return json(res, 200, { roots: settings.current() });
    } catch {
      return json(res, 400, { error: "Choose existing deliverable folders. The whole workspace and private folders cannot be shared." });
    }
  };
}
