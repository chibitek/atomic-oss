# Atomic computer tools (This computer, macOS)

Atomic's local computer bridge (`server/mcp-bridge.ts` via `server/local-computer-proxy.ts`) shows every engine one catalog: the fast Mac tools below plus Cua Driver's own tools. Source: `server/local-computer-tools.ts`.

Why: Cua Driver's `launch_app` opens apps in the background. `open_app` launches, raises, waits for a window and returns pid + window_id in one call.

| Tool | What it does |
|---|---|
| open_app | Launch/open + bring to front + wait for window (default on). |
| focus_app | Raise a running app (or open it). |
| focus_window | Raise one window (alias of bring_to_front). |
| wait_for_window | Wait for an app window (optional title text, frontmost). |
| list_running_apps | Visible apps (name, bundle_id, pid, frontmost). |
| get_frontmost_app | Front app + front window. |
| open_url | http/https/mailto in the real default browser/mail app. |
| show_notification | macOS banner. |
| close_window | File > Close Window (alias of invoke_menu). |
| move_resize_window | Alias of set_window_frame. |

Driver tools kept (descriptions tightened): click, double_click, right_click, drag, scroll, type_text, press_key, hotkey, get_window_state, clipboard_read, clipboard_write, list_windows, list_apps, launch_app (background only) and the rest.

Safety: the who-is-driving gate and Atomic Live deny rules run before any call; clipboard_write text is checked like typed text; open_url allows only http, https and mailto; app names cannot start with a dash; nothing runs through a shell; no secrets are read.
