// Generate iPhone's offline classes from the desktop's deterministic grading code.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModelLevels } from "../server/model-levels/index.ts";
const directory = mkdtempSync(join(tmpdir(), "atomic-phone-classes-"));
try {
  const models = createModelLevels({ dataDir: directory, apiKey: () => undefined }).graded();
  writeFileSync("ios/Sources/CompanionCore/Resources/model-classes.json", JSON.stringify({ models: models.map(({ id, runs, modelClass }) => ({ id, runs, modelClass: { modelClass: modelClass.modelClass } })) }, null, 2) + "\n");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
