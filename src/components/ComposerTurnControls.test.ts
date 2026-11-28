import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComposerTurnControls } from "./ComposerTurnControls";
import { t } from "@/lib/i18n";

const noop = () => {};
const render = (canHold: boolean, held = false) => renderToStaticMarkup(createElement(ComposerTurnControls, {
  busy: true, locked: false, canHold, held, onStop: noop, onPause: noop, onResume: noop,
}));
describe("turn controls", () => {
  it("keeps Stop available without offering an unsupported Pause", () => {
    const html = render(false);
    expect(html).toContain(`aria-label="${t("chat.stopTurn")}"`);
    expect(html).not.toContain(`aria-label="${t("chat.pauseTurn")}"`);
    expect(html).not.toContain(`aria-label="${t("chat.resumeTurn")}"`);
  });
  it("labels supported Pause and Resume distinctly", () => {
    expect(render(true)).toContain(`aria-label="${t("chat.pauseTurn")}"`);
    expect(render(true, true)).toContain(`aria-label="${t("chat.resumeTurn")}"`);
  });
});
