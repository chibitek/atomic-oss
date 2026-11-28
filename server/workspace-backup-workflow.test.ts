import { expect, it } from "vitest";
import { verifyWorkspaceBackup } from "../scripts/verify-workspace-backup.ts";

it.each([false, true])("restores an encrypted workspace through the real server and continues its original chat", async (selective) => {
  const result = await verifyWorkspaceBackup(undefined, selective);
  console.info(JSON.stringify(result));
  expect(result).toMatchObject({
    ok: true, identicalIds: true, transcriptPreserved: true, conversationContinued: true,
    attachmentBytesPreserved: true, skillAndProfilePreserved: true, sourceCredentialsExcluded: true, destinationCredentialsUnchanged: true,
    clientStateAllowlisted: true, oldDataSafetyCopy: true,
  });
}, 150_000);
