# Computer pointer contract (phone to host)

Status: **confirmed by Atomic Engineering, 2026-11-01**, with the amendments marked below. Host side: `server/remote-desktop.ts` (macOS today). Phone side: `ios/Sources/CompanionCore/ComputerViewport.swift` (PR #500).

## Route and auth

- Frames: `POST /api/bots/:id/computer/remote-frame` (body `{}`).
- Pointer events: `POST /api/bots/:id/computer/remote-input` with `type: "pointer"`.
- Both already pass the companion gateway (`CLOUD_DESKTOP_CONTROL_ROUTE`) only for a device with remote desktop access. Input also needs the person to hold Take control (`computer-control`), which pauses the bot: without it the host answers 409 and nothing reaches the computer.
- **Amended:** pointer events are measured against the last `remote-frame` the host returned for that bot, not against the bot's live `screen` frames. Those frames show whatever surface the bot is using (Local VM, cloud desktop, browser), at a size the host does not record, so a tap on them cannot be mapped honestly. The phone controls This Mac from `remote-frame` pictures.

## What the host sends

```
remote-frame -> { image: "data:image/jpeg;base64,...",
                  width, height,            // display pixels (absolute click space, unchanged)
                  frameWidth, frameHeight,  // NEW: the JPEG's own pixel size
                  display: "primary",       // NEW: the display it was captured from
                  platform: "darwin" }      // 2026-11-04: Node's process.platform; picks Cmd or Ctrl for the phone's shortcut bar
```

`frameWidth`/`frameHeight` are read from the JPEG itself, so the phone never has to guess the shrink.

## What the phone sends

The phone does all zoom, pan and letterbox math. It sends a point in the frame the person was looking at:

```
{ type: "pointer",
  action: "tap" | "doubleTap" | "secondaryTap" | "drag" | "scroll",
  u: 0...1, v: 0...1,                  // normalized over the frame image, origin top-left
  frameWidth: int, frameHeight: int,   // echo of the frame's frameWidth/frameHeight
  display?: string,                    // echo of the frame's display (optional)
  toU, toV: 0...1,                     // drag only: where the finger lifted
  direction: "up"|"down"|"left"|"right", amount?: 1...20 }  // scroll only (amount default 3)
```

Taps in the letterbox bars are never sent. Zoom level and pan are not sent; (u, v) already accounts for them.

**Amended:** `move` is dropped (a phone has no hover, and the driver's move is an overlay cursor, not the real one). `drag` and `scroll` are added.

## What the host does

1. **Stale frame.** Reject with `409 { code: "stale-frame" }` when no frame has been sent for that bot yet, when `frameWidth`/`frameHeight` differ from the last frame sent, or when `display` is given and differs. The phone keeps showing the marker, waits for the next frame and lets the person tap again. It must not retry the same point.
2. **Map.** The capture shrink is uniform, so (u, v) is the same fraction of the display: pixel = (floor(u * width), floor(v * height)), clamped to the last pixel. No need to undo the JPEG size.
3. **Monitor and scale.** Each display has a layout `{ id, width, height (pixels), scale (pixels per point), originX, originY (global points) }`. The host computes both display pixels and global points (origin + pixel / scale). macOS delivers through Cua Driver's desktop target, which takes display pixels and does the point and Retina conversion itself. A backend that wants global points (CGEvent, Windows SendInput, X11) uses the point form.

Tests: `server/remote-desktop.test.ts` (Retina scale, multi-monitor origins including negative and 150% DPI, edge clamping, shrink independence, stale-frame rejection, route gating).

## Scope today and seams

- **macOS only.** The route's darwin gate in `remoteDesktopRoute` is the switch for Windows and Linux. Cua Driver ships for both, so the work there is lifting the gate and checking its desktop target on each platform.
- **Primary display only.** Cua Driver's desktop target addresses `display_id: "primary"` in this release, and that is all `remote-frame` captures. When a host captures more than one monitor, `remote-frame` returns that monitor's `display` id and the phone echoes it back; no wire change is needed.
- The existing absolute `click`/`scroll`/`type`/`key` inputs are unchanged, so the shipped `RemoteDesktopView` keeps working.
- Android parity (`ComputerScreen.kt`) is a separate follow-up.
