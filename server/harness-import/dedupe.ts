// Skill de-duplication: exact copies merge into one, near-duplicates are
// only flagged, because choosing between two diverged skills is a person's
// call.
import { createHash } from "node:crypto";

import type { SourceSkill } from "./model.ts";
import type { ImportRules } from "./rules.ts";

export interface DedupeResult {
  kept: SourceSkill[];
  /** slug -> slug it was merged into */
  merged: Map<string, string>;
  nearDuplicates: Array<{ a: string; b: string; similarity: number; reason: "configured" | "similar" }>;
}

const fingerprint = (skill: SourceSkill) =>
  createHash("sha256")
    .update(skill.files.map((file) => `${file.file}\0${file.content.replace(/\r\n/g, "\n").trim()}`).join("\0\0"))
    .digest("hex");

function words(skill: SourceSkill): Set<string> {
  const text = skill.files.map((file) => file.content).join("\n").toLowerCase();
  return new Set(text.match(/[a-z0-9]{3,}/g) ?? []);
}

export function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

export function dedupeSkills(skills: SourceSkill[], rules: Pick<ImportRules, "nearDuplicatePairs" | "nearDuplicateThreshold">): DedupeResult {
  const sorted = [...skills].sort((a, b) => a.slug.localeCompare(b.slug));
  const byPrint = new Map<string, SourceSkill>();
  const merged = new Map<string, string>();
  const kept: SourceSkill[] = [];
  for (const skill of sorted) {
    const print = fingerprint(skill);
    const first = byPrint.get(print);
    if (first) {
      merged.set(skill.slug, first.slug);
      continue;
    }
    byPrint.set(print, skill);
    kept.push(skill);
  }

  const nearDuplicates: DedupeResult["nearDuplicates"] = [];
  const vocab = new Map(kept.map((skill) => [skill.slug, words(skill)]));
  const configured = new Set(rules.nearDuplicatePairs.map(([a, b]) => [a, b].sort().join("\0")));
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      const a = kept[i]!.slug;
      const b = kept[j]!.slug;
      const score = Math.round(similarity(vocab.get(a)!, vocab.get(b)!) * 100) / 100;
      if (configured.has([a, b].sort().join("\0"))) nearDuplicates.push({ a, b, similarity: score, reason: "configured" });
      else if (score >= rules.nearDuplicateThreshold) nearDuplicates.push({ a, b, similarity: score, reason: "similar" });
    }
  }
  return { kept, merged, nearDuplicates };
}
