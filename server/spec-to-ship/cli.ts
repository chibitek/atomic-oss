// pnpm spec:check <file ...> [--kind spec|plan|review|ship] [--template]
// pnpm spec:check --templates
// pnpm spec:gate --plan "<reply>" --action "<next step>" [--step "<reply>"]
//
// Exit 0 when everything passes (or the gate says proceed), 1 when not,
// 2 on a usage error.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { classifyApproval, gateAction, isBlanketStage } from "./approval-gate.ts";
import { DOCUMENT_KINDS, detectKind, TEMPLATE_DIR, TEMPLATES, validateDocument, type DocumentKind } from "./documents.ts";

const USAGE = `usage: spec:check <file ...> [--kind spec|plan|review|ship] [--template]
       spec:check --templates
       spec:gate --plan "<reply>" --action "<next step>" [--step "<reply>"]`;

function option(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function check(argv: string[]): number {
  const templates = argv.includes("--templates");
  const template = templates || argv.includes("--template");
  const kindOption = option(argv, "--kind");
  if (kindOption && !DOCUMENT_KINDS.includes(kindOption as DocumentKind)) {
    console.error(`unknown kind ${kindOption}\n${USAGE}`);
    return 2;
  }
  const files = templates
    ? Object.values(TEMPLATES).map((name) => join(TEMPLATE_DIR, name))
    : argv.filter((arg, index) => !arg.startsWith("--") && argv[index - 1] !== "--kind");
  if (!files.length) {
    console.error(USAGE);
    return 2;
  }
  let failed = false;
  for (const file of files) {
    const markdown = readFileSync(file, "utf8");
    const kind = (kindOption as DocumentKind | undefined) ?? detectKind(markdown, file);
    if (!kind) {
      console.error(`${file}: cannot tell the document kind; add <!-- spec-to-ship: spec --> or pass --kind`);
      failed = true;
      continue;
    }
    const result = validateDocument(kind, markdown, { template });
    for (const problem of result.problems) console.log(`${file}${problem.line ? `:${problem.line}` : ""}  ${kind}  ${problem.message}`);
    console.log(`${file}: ${kind} ${result.ok ? "pass" : "FAIL"}${template ? " (template)" : ""}`);
    failed ||= !result.ok;
  }
  return failed ? 1 : 0;
}

function gate(argv: string[]): number {
  const planReply = option(argv, "--plan");
  const action = option(argv, "--action");
  if (planReply === undefined || action === undefined) {
    console.error(USAGE);
    return 2;
  }
  const decision = gateAction({ action, planReply, actionReply: option(argv, "--step") });
  console.log(`plan reply: ${decision.plan.verdict} (${decision.plan.reason})`);
  if (decision.step) console.log(`step reply: ${decision.step.verdict} (${classifyApproval(option(argv, "--step") ?? "").reason})`);
  if (decision.categories.length) console.log(`always-stop categories: ${decision.categories.join(", ")}`);
  if (isBlanketStage(action)) console.log("build loop: stage only the files this task touched, not everything");
  console.log(`${decision.proceed ? "PROCEED" : "STOP"}: ${decision.reason}`);
  return decision.proceed && !isBlanketStage(action) ? 0 : 1;
}

const [command, ...rest] = process.argv.slice(2);
if (command === "check") process.exitCode = check(rest);
else if (command === "gate") process.exitCode = gate(rest);
else {
  console.error(USAGE);
  process.exitCode = 2;
}
