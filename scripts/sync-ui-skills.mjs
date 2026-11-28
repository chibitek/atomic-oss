// Re-sync the vendored UI design skills (resources/skills/ui-library,
// shared/addons.ts "ui-skills") from Chibitek's vetted mirror.
//
//   node scripts/sync-ui-skills.mjs [--from ~/repos/atomic-skill-library]
//
// Copies only the skills the mirror's registry.json marks INCLUDE or
// INCLUDE-WITH-PATCH, and only their text files: example images and fonts
// stay out to keep the app small. Each skill's license text comes along, and
// VETTING.md, EXCLUDED.md and a trimmed registry.json record what was
// reviewed. The mirror must be committed and clean, so the recorded commit
// names exactly what was copied. Nothing is fetched from the internet.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const projectDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const UI_LIBRARY = path.join(projectDir, "resources", "skills", "ui-library");
const TEXT_EXTENSIONS = new Set(["", ".md", ".txt", ".json", ".yaml", ".yml", ".html", ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".sh", ".svg", ".xml", ".toml"]);

export function isTextFile(file) {
  if (!TEXT_EXTENSIONS.has(path.extname(file).toLowerCase())) return false;
  const bytes = readFileSync(file);
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function copyText(from, to, skipped) {
  for (const name of readdirSync(from).sort()) {
    const source = path.join(from, name);
    const target = path.join(to, name);
    const info = statSync(source);
    if (info.isDirectory()) {
      copyText(source, target, skipped);
    } else if (info.isFile() && isTextFile(source)) {
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(source, target);
    } else {
      skipped.push({ file: path.relative(from, source), bytes: info.size });
    }
  }
}

export function indexLine(skill) {
  return `- ${skill.slug}: ${skill.description.replace(/\s+/g, " ").trim()} (${skill.local_path})`;
}

export function syncUiSkills(from) {
  const status = execFileSync("git", ["-C", from, "status", "--porcelain"], { encoding: "utf8" }).trim();
  if (status) throw new Error(`${from} has uncommitted changes; commit them before syncing`);
  const commit = execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const registry = JSON.parse(readFileSync(path.join(from, "registry.json"), "utf8"));
  const included = registry.skills.filter((skill) => skill.verdict === "INCLUDE" || skill.verdict === "INCLUDE-WITH-PATCH");
  rmSync(UI_LIBRARY, { recursive: true, force: true });
  mkdirSync(UI_LIBRARY, { recursive: true });
  const skipped = [];
  const licenses = new Set();
  for (const skill of included) {
    copyText(path.join(from, skill.local_folder), path.join(UI_LIBRARY, skill.local_folder), skipped);
    if (!existsSync(path.join(UI_LIBRARY, skill.local_path))) throw new Error(`${skill.id}: ${skill.local_path} is missing after the copy`);
    if (skill.license.file) licenses.add(skill.license.file);
  }
  for (const file of licenses) {
    mkdirSync(path.dirname(path.join(UI_LIBRARY, file)), { recursive: true });
    copyFileSync(path.join(from, file), path.join(UI_LIBRARY, file));
  }
  for (const file of ["VETTING.md", "EXCLUDED.md"]) copyFileSync(path.join(from, file), path.join(UI_LIBRARY, file));
  const trimmed = {
    ...registry,
    mirror: { repository: "atomic-skill-library (Chibitek)", commit },
    atomic: {
      copied: "INCLUDE and INCLUDE-WITH-PATCH skills only, text files only",
      skippedFiles: skipped.length,
      skippedBytes: skipped.reduce((sum, entry) => sum + entry.bytes, 0),
    },
    skills: included.map(({ skillspector, ...skill }) => ({ ...skill, skillspector: { recommendation: skillspector?.recommendation, risk_score: skillspector?.risk_score } })),
  };
  writeFileSync(path.join(UI_LIBRARY, "registry.json"), `${JSON.stringify(trimmed, null, 2)}\n`);
  const available = included.filter((skill) => skill.default_enabled !== false);
  const onRequest = included.filter((skill) => skill.default_enabled === false);
  writeFileSync(path.join(UI_LIBRARY, "INDEX.md"), [
    "# UI design skills",
    "",
    "Reviewed skills for interface design, motion and accessibility. Each line: name, what it is for, and its SKILL.md relative to this folder.",
    "Follow Apple HIG and Liquid Glass first: tinted glass washes, backdrop blur on static surfaces, bevel highlights and the float shadow are intended. There is no gradient ban.",
    "",
    ...available.map(indexLine),
    "",
    "## Only when the person asks for it by name",
    "",
    ...onRequest.map((skill) => `${indexLine(skill)} ${skill.chibitek_policy ?? ""}`.trim()),
    "",
  ].join("\n"));
  return { commit, skills: included.length, skippedFiles: skipped.length, skippedBytes: trimmed.atomic.skippedBytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf("--from");
  const from = index === -1 ? path.join(homedir(), "repos", "atomic-skill-library") : path.resolve(process.argv[index + 1]);
  console.log(JSON.stringify(syncUiSkills(from)));
}
