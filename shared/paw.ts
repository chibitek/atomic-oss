// PAW (Personal AI Workspace) facts both the server (server/paw/) and the
// app (the setup interview, Settings) need.

/** Chibitek's department packs. Erick Grau owns every one for now. */
export const CHIBITEK_DEPARTMENTS = [
  { id: "service-desk", name: "Service Desk" },
  { id: "development", name: "Development" },
  { id: "back-office", name: "Back Office" },
  { id: "creative", name: "Creative" },
  { id: "sales-and-marketing", name: "Sales and Marketing" },
] as const;

/** The setup interview's answers. Every field optional: Skip for now
 * still creates PAW, only without an about-me. Extra fields support the
 * build-paw skill's groups A–G; the short wizard only fills the first six. */
export interface PawInterviewAnswers {
  name?: string;
  role?: string;
  department?: string;
  company?: string;
  goals?: string;
  workingStyle?: string;
  neverDo?: string;
  offer?: string;
  market?: string;
  mission?: string;
  hardRules?: string;
  teamOwns?: string;
  teamVoice?: string;
  tools?: string;
  toolsApproved?: string;
  toolsForbidden?: string;
  voice?: string;
  preferWords?: string;
  avoidWords?: string;
  positioning?: string;
  aiUse?: string;
  engineeringRules?: string;
  secretsOk?: boolean;
  projects?: string;
  privateProjects?: string;
  ownerEmail?: string;
}

/** The short wizard interview can be sent once at least one answer is filled in. */
export function interviewHasAnswers(answers: PawInterviewAnswers): boolean {
  return ["role", "department", "company", "goals", "workingStyle"].some((key) => Boolean(answers[key as keyof PawInterviewAnswers]?.toString().trim()));
}
