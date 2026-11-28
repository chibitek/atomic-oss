import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/i18n";

import { DictationSettings } from "./DictationSettings";

describe("DictationSettings", () => {
  it("explains that dictation in other apps needs the Mac app when the desktop bridge is absent", () => {
    const html = renderToStaticMarkup(createElement(DictationSettings));
    expect(html).toContain(t("dictation.title"));
    expect(html).toContain(t("dictation.support.platform"));
  });
});
