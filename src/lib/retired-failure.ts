// Up to 0.1.240 a finished answer was followed by this line whenever one tool
// call in it had failed or been denied, and 0.2.2 still wrote it for denied
// ones. It never said anything the call itself does not, so chats that saved
// it leave it out.
const RETIRED = /^(?:error: |Incident: .*")One or more tool operations (?:failed or )?were denied\b/;

export function isRetiredFailure(message: { kind?: string; tool?: { name: string } }): boolean {
  return message.kind === "activity" && RETIRED.test(message.tool?.name ?? "");
}
