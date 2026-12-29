import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { countdown, type AtomicTimer } from "../../shared/timers";
import { TimerRow } from "./TimerStrip";

const timer = (over: Partial<AtomicTimer> = {}): AtomicTimer => ({ id: "a", kind: "timer", label: "", durationMs: 660_000, endsAt: 660_000, ringingSince: null, ...over });
const html = (value: AtomicTimer, now = 0) => renderToStaticMarkup(createElement(TimerRow, { timer: value, now, onRemove: () => undefined }));

it("counts down, then offers Stop while ringing", () => {
  expect([countdown(660_000), countdown(3_765_000), countdown(900), countdown(-5)]).toEqual(["11:00", "1:02:45", "0:01", "0:00"]);
  expect(html(timer())).toContain("11:00");
  expect(html(timer({ label: "Pasta" }), 60_000)).toMatch(/Pasta.*10:00/);
  expect(html(timer({ ringingSince: 660_000 }), 661_000)).toMatch(/Ringing.*Stop/);
});
