// PAW sync with Nexus (the paw_pull and paw_push tools, chibitek/nexus
// src/paw). The folder on this computer stays the working copy; Nexus holds
// the copy every computer syncs to.
//
// Shared layers (paw.yaml, org/, departments/): pulled, read-only here.
// The person's layer (me/, never me/personal/): two-way. What decides each
// file is what changed since the last sync: only here (push), only in Nexus
// (take it), or both (keep this computer's text, and save Nexus's beside it
// as "<name>.nexus-copy.md"). A file this computer has never synced takes
// Nexus's text, with what was written here kept as "<name>.local-copy.md".
// Either way nothing is lost.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { looksLikeSecret } from "./change-requests.ts";
import type { PulledLayer } from "./sync.ts";
import { PAW_MANIFEST_FILE } from "./manifest.ts";
import { writeText } from "./workspace.ts";

export interface PawNexusClient {
  call(tool: string, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
}

/** What this computer last agreed with Nexus on, per me/ path. An empty
 * checksum records a deletion. */
export type NexusMeState = Record<string, { version: number; sha256: string }>;

interface RemoteFile {
  path: string;
  layer: string;
  sha256: string;
  version: number;
  deleted: boolean;
  content?: string;
}

const PUSH_BATCH = 200;
const MAX_PULL_ROUNDS = 50;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function remoteFiles(value: unknown): RemoteFile[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): RemoteFile[] => {
    const file = entry as Partial<RemoteFile> | null;
    if (!file || typeof file.path !== "string" || typeof file.sha256 !== "string" || typeof file.version !== "number") return [];
    return [{
      path: file.path, layer: String(file.layer ?? ""), sha256: file.sha256, version: file.version, deleted: file.deleted === true,
      ...(typeof file.content === "string" ? { content: file.content } : {}),
    }];
  });
}

/** A path Nexus sent that is safe to write under the workspace. */
function safePath(path: string): boolean {
  return !path.includes("\\") && !path.startsWith("/") && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Every file Nexus holds for this person, with the text of those that
 * differ from `have`. Bodies arrive in batches, so this pulls until done. */
async function pullAll(client: PawNexusClient, have: Record<string, string>, departments?: readonly string[]): Promise<Map<string, RemoteFile>> {
  const files = new Map<string, RemoteFile>();
  const held = { ...have };
  for (let round = 0; round < MAX_PULL_ROUNDS; round++) {
    const answer = await client.call("paw_pull", { have: held, ...(departments ? { departments: [...departments] } : {}) });
    if (answer.success !== true) throw new Error(String(answer.error ?? "Nexus refused the PAW pull"));
    for (const file of remoteFiles(answer.files)) {
      if (!safePath(file.path)) continue;
      const earlier = files.get(file.path);
      files.set(file.path, file.content === undefined && earlier?.sha256 === file.sha256 ? earlier : file);
      if (file.content !== undefined) held[file.path] = file.sha256;
    }
    if (!(Number(answer.pending) > 0)) return files;
  }
  throw new Error("Nexus kept reporting more PAW files than it sent");
}

/** The organization and department layers as Nexus holds them, or null when
 * Nexus has no workspace for this organization yet (no paw.yaml): an empty
 * Nexus must never clear the copy on this computer. */
export async function pullSharedLayers(client: PawNexusClient, departments: readonly string[]): Promise<PulledLayer | null> {
  const remote = await pullAll(client, {}, departments);
  const files: Record<string, string> = {};
  for (const file of remote.values()) {
    if (file.layer !== "me" && !file.deleted && file.content !== undefined) files[file.path] = file.content;
  }
  return PAW_MANIFEST_FILE in files ? { files } : null;
}

export interface PersonalSyncResult {
  known: NexusMeState;
  pushed: number;
  pulled: number;
  removed: number;
  /** Changed on two computers: this computer's text was kept and Nexus's saved beside it. */
  conflicts: string[];
  /** Files Nexus would not take, with its reason. */
  refused: string[];
}

function copyPath(path: string, tag: "nexus-copy" | "local-copy"): string {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") ? `${path.slice(0, dot)}.${tag}${path.slice(dot)}` : `${path}.${tag}`;
}

/** Two-way sync of the person's layer. `local` is me/ without me/personal/
 * and without anything that looks like a secret (sync.ts personalBackupFiles). */
export async function syncPersonalLayer(input: {
  root: string;
  client: PawNexusClient;
  local: Record<string, string>;
  known: NexusMeState;
  /** Template text nobody wrote: dropped without a copy when Nexus has the real file. */
  isPlaceholder?: (body: string) => boolean;
}): Promise<PersonalSyncResult> {
  const { root, client, local } = input;
  const have = Object.fromEntries(Object.entries(local).map(([path, body]) => [path, sha256(body)]));
  const remote = new Map([...(await pullAll(client, have)).entries()]
    .filter(([path, file]) => file.layer === "me" && path.startsWith("me/") && !path.startsWith("me/personal/")));
  const known: NexusMeState = { ...input.known };
  const result: PersonalSyncResult = { known, pushed: 0, pulled: 0, removed: 0, conflicts: [], refused: [] };
  const pushes: Array<Record<string, unknown>> = [];
  const take = (path: string, file: RemoteFile) => {
    if (file.deleted) {
      rmSync(join(root, ...path.split("/")), { force: true });
      result.removed++;
    } else if (file.content !== undefined && !looksLikeSecret(file.content)) {
      writeText(root, path, file.content);
      result.pulled++;
    } else return;
    known[path] = { version: file.version, sha256: file.deleted ? "" : file.sha256 };
  };

  for (const path of new Set([...Object.keys(local), ...remote.keys(), ...Object.keys(known)])) {
    const body = local[path];
    const mine = body === undefined ? "" : have[path]!;
    const theirs = remote.get(path);
    const last = known[path];
    if (!theirs) {
      if (body !== undefined) pushes.push({ path, content: body, base_version: 0 });
      else delete known[path];
      continue;
    }
    if (mine === (theirs.deleted ? "" : theirs.sha256)) {
      known[path] = { version: theirs.version, sha256: mine };
      continue;
    }
    if (!last && body !== undefined && !theirs.deleted) {
      // First sync of this file on this computer: Nexus wins, and text a person wrote here is kept beside it.
      if (!input.isPlaceholder?.(body)) {
        writeText(root, copyPath(path, "local-copy"), body);
        result.conflicts.push(path);
      }
      take(path, theirs);
      continue;
    }
    const changedHere = last ? mine !== last.sha256 : body !== undefined;
    const changedThere = !last || theirs.version !== last.version;
    if (!changedHere || (changedThere && body === undefined)) take(path, theirs);
    else if (!changedThere || theirs.deleted) {
      pushes.push(body === undefined ? { path, delete: true, base_version: theirs.version } : { path, content: body, base_version: theirs.version });
    } else {
      if (theirs.content !== undefined && !looksLikeSecret(theirs.content)) writeText(root, copyPath(path, "nexus-copy"), theirs.content);
      pushes.push({ path, content: body, base_version: theirs.version });
      result.conflicts.push(path);
    }
  }

  for (let start = 0; start < pushes.length; start += PUSH_BATCH) {
    const answer = await client.call("paw_push", { files: pushes.slice(start, start + PUSH_BATCH) });
    if (answer.success !== true) throw new Error(String(answer.error ?? "Nexus refused the PAW push"));
    for (const entry of Array.isArray(answer.results) ? answer.results : []) {
      const outcome = entry as { path?: unknown; status?: unknown; reason?: unknown; file?: unknown };
      if (typeof outcome.path !== "string") continue;
      const [file] = remoteFiles([outcome.file]);
      if ((outcome.status === "saved" || outcome.status === "unchanged") && file) {
        known[outcome.path] = { version: file.version, sha256: file.deleted ? "" : file.sha256 };
        if (outcome.status === "saved") result.pushed++;
      } else if (outcome.status === "unchanged") delete known[outcome.path];
      else if (outcome.status === "refused") result.refused.push(`${outcome.path}: ${String(outcome.reason ?? "refused")}`);
      // conflict: another computer got there first; the next sync settles it
    }
  }
  return result;
}
