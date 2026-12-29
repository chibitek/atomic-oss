// The real composer over a fabricated store, for layout checks at any width.
// No app server: the page makes no /api calls, so the proxy target is unused.
//
//   node --experimental-strip-types scripts/verify-composer-layout.ts
//     prints the page's URL and waits, for looking at one state by hand
//   OMB_VERIFY_PLAYWRIGHT=<playwright module> node --experimental-strip-types scripts/verify-composer-layout.ts --measure [dir]
//     measures every state in a browser and saves pictures to dir (.verification);
//     add --picker after dir to measure only the approval level picker
import path from "node:path";
import { measureComposerLayout } from "./testing/composer-layout-measure.ts";
import { measureComposerPicker } from "./testing/composer-picker-measure.ts";
import { mountPreview, parkUntilSignal, REPO_ROOT } from "./testing/preview-fixture.ts";

const ui = await mountPreview({ info: { url: "http://127.0.0.1:9" } }, {
  entry: "/src/testing/composer-layout.tsx", route: "/__composer-layout.html",
  title: "Isolated composer layout verification", logLevel: "silent",
});
try {
  const measure = process.argv.indexOf("--measure");
  if (measure > 0) {
    const outputDir = path.resolve(REPO_ROOT, process.argv[measure + 1] ?? ".verification");
    // --picker: only the approval level picker's states, which is the quick check after a change to it.
    const layout = process.argv.includes("--picker") ? undefined : await measureComposerLayout(ui.previewUrl, outputDir);
    console.log(JSON.stringify({ ...layout, picker: await measureComposerPicker(ui.previewUrl, outputDir) }, null, 2));
  } else {
    // ?width=560&busy=1&steer=1&god=1&workspace=1&goal=turns|timed&goalstatus=paused&mode=ask&locale=de&skin=light&attach=1&refuse=1&text=…
    // and for the level picker: &trusted=1 (the packaged desktop app), &engine=atomic (no full access of its own), &shared=1
    console.log(JSON.stringify({ previewUrl: ui.previewUrl }));
    await parkUntilSignal();
  }
} finally {
  await ui.close();
}
