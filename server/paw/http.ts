// HTTP helpers for PAW interview endpoints. Kept out of server/index.ts so
// that file stays within its size ratchet.
import type { BuildPawAnswers } from "./fill.ts";
import type { InterviewAnswers } from "./workspace.ts";
import type { PawService } from "./service.ts";

const field = (body: Record<string, unknown> | null | undefined, key: string, max: number) =>
  (typeof body?.[key] === "string" ? (body[key] as string).slice(0, max) : undefined);

export function shortInterviewAnswers(body: Record<string, unknown> | null | undefined): InterviewAnswers {
  return {
    name: field(body, "name", 80),
    role: field(body, "role", 120),
    department: field(body, "department", 80),
    company: field(body, "company", 120),
    goals: field(body, "goals", 2_000),
    workingStyle: field(body, "workingStyle", 2_000),
  };
}

export function buildPawAnswersFromBody(body: Record<string, unknown> | null | undefined): BuildPawAnswers {
  return {
    ...shortInterviewAnswers(body),
    neverDo: field(body, "neverDo", 2_000),
    offer: field(body, "offer", 2_000),
    market: field(body, "market", 2_000),
    mission: field(body, "mission", 2_000),
    hardRules: field(body, "hardRules", 2_000),
    teamOwns: field(body, "teamOwns", 2_000),
    teamVoice: field(body, "teamVoice", 2_000),
    tools: field(body, "tools", 2_000),
    toolsApproved: field(body, "toolsApproved", 2_000),
    toolsForbidden: field(body, "toolsForbidden", 2_000),
    voice: field(body, "voice", 2_000),
    preferWords: field(body, "preferWords", 1_000),
    avoidWords: field(body, "avoidWords", 1_000),
    positioning: field(body, "positioning", 2_000),
    aiUse: field(body, "aiUse", 2_000),
    engineeringRules: field(body, "engineeringRules", 2_000),
    secretsOk: body?.secretsOk === true,
    projects: field(body, "projects", 2_000),
    privateProjects: field(body, "privateProjects", 2_000),
    ownerEmail: field(body, "ownerEmail", 120),
  };
}

export function interviewPlanResponse(paw: PawService, body: Record<string, unknown> | null | undefined) {
  const plan = paw.planInterview(buildPawAnswersFromBody(body));
  return {
    fillState: paw.fillState(),
    entries: plan.entries.map(({ path, summary, policy }) => ({ path, summary, policy })),
    changelogLine: plan.changelogLine,
  };
}

export async function interviewCommitResponse(paw: PawService, body: Record<string, unknown> | null | undefined) {
  const confirmPolicies = Array.isArray(body?.confirmPolicies)
    ? body.confirmPolicies.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 200))
    : [];
  const { plan, result, status } = await paw.commitInterview(buildPawAnswersFromBody(body), {
    confirm: body?.confirm === true,
    confirmPolicies,
    allowPersonal: body?.allowPersonal === true,
    chibitek: body?.chibitek === true,
  });
  return {
    status,
    written: result.written,
    rejected: result.rejected,
    changelog: result.changelog,
    plan: plan.entries.map(({ path, summary, policy }) => ({ path, summary, policy })),
  };
}

/** Whether this turn should mount the build-paw skill. */
export function shouldMountBuildPaw(input: {
  runOn?: string;
  personalBot: boolean;
  freeBilling: boolean;
  needsInterview: boolean;
}): boolean {
  return input.runOn !== "cloud" && !input.personalBot && !input.freeBilling && input.needsInterview;
}
