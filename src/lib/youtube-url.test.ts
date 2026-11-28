import { describe, expect, it } from "vitest";

import { NOT_A_VIDEO_LINK, parseStartTime, parseYouTubeUrl, PLAYLIST_ONLY_LINK } from "./youtube-url.ts";

const ID = "dQw4w9WgXcQ";

describe("parseYouTubeUrl", () => {
  it.each([
    [`https://youtu.be/${ID}`, 0],
    [`youtu.be/${ID}?t=42`, 42],
    [`https://www.youtube.com/watch?v=${ID}&t=90`, 90],
    [`https://www.youtube.com/watch?v=${ID}&t=1m30s`, 90],
    [`https://www.youtube.com/watch?v=${ID}#t=1h2m3s`, 3723],
    [`http://youtube.com/watch?feature=share&v=${ID}`, 0],
    [`www.youtube.com/watch?v=${ID}`, 0],
    [`https://m.youtube.com/watch?v=${ID}&t=15s`, 15],
    [`https://music.youtube.com/watch?v=${ID}`, 0],
    [`https://www.youtube.com/live/${ID}?si=abc`, 0],
    [`https://www.youtube.com/live/${ID}?t=600`, 600],
    [`https://www.youtube.com/embed/${ID}?start=30`, 30],
    [`https://www.youtube-nocookie.com/embed/${ID}`, 0],
    [`https://www.youtube.com/shorts/${ID}`, 0],
    [`https://www.youtube.com/v/${ID}`, 0],
    [`https://www.youtube.com/watch?v=${ID}&time_continue=12`, 12],
    [`  https://YOUTU.BE/${ID}  `, 0],
  ])("opens %s at %is", (input, startS) => {
    expect(parseYouTubeUrl(input)).toEqual({ ok: true, videoId: ID, startS });
  });

  it("keeps the playlist id next to the video", () => {
    expect(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}&list=PLabc123_-`)).toEqual({ ok: true, videoId: ID, startS: 0, playlistId: "PLabc123_-" });
  });

  it("refuses a playlist with no video in one sentence", () => {
    expect(parseYouTubeUrl("https://www.youtube.com/playlist?list=PLabc123")).toEqual({ ok: false, error: PLAYLIST_ONLY_LINK });
  });

  it.each([
    "",
    "not a link",
    ID,
    `https://vimeo.com/${ID}`,
    `https://www.youtube.com.evil.example/watch?v=${ID}`,
    `https://user@www.youtube.com/watch?v=${ID}`,
    `javascript:alert(1)//youtu.be/${ID}`,
    `ftp://youtu.be/${ID}`,
    "https://www.youtube.com/@chibitek",
    "https://www.youtube.com/channel/UC1234567890",
    "https://www.youtube.com/watch?v=short",
    `https://www.youtube.com/watch?v=${ID}x`,
    "https://youtu.be/",
  ])("refuses %j with one sentence", (input) => {
    const result = parseYouTubeUrl(input);
    expect(result).toEqual({ ok: false, error: NOT_A_VIDEO_LINK });
  });

  it("ignores a start time it cannot read or that runs past a day", () => {
    expect(parseYouTubeUrl(`https://youtu.be/${ID}?t=soon`)).toEqual({ ok: true, videoId: ID, startS: 0 });
    expect(parseYouTubeUrl(`https://youtu.be/${ID}?t=999999`)).toEqual({ ok: true, videoId: ID, startS: 0 });
  });

  it("writes each refusal as one sentence", () => {
    for (const message of [NOT_A_VIDEO_LINK, PLAYLIST_ONLY_LINK]) {
      expect(message.match(/[.!?]/g)).toHaveLength(1);
      expect(message.endsWith(".")).toBe(true);
    }
  });
});

describe("parseStartTime", () => {
  it.each([
    ["90", 90], ["90s", 90], ["2m", 120], ["1m5s", 65], ["1h", 3600], ["1H2M3S", 3723],
  ])("reads %s as %i", (raw, seconds) => expect(parseStartTime(raw)).toBe(seconds));

  it.each(["", "abc", "1:30", "-5", "1.5"])("returns null for %j", (raw) => expect(parseStartTime(raw)).toBeNull());
});
