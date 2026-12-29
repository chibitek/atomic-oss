#!/bin/sh
set -eu

# dpkg preserves an existing directory's mode during an in-place upgrade.
# OpenMausBot 0.1.7 installed the application ancestors as 0775, which makes
# the bundled Cua Driver correctly reject its own executable path. A configured
# DEB also needs Electron's Chromium sandbox to be root-owned and setuid. The
# bot's separate Chrome uses its normal user-namespace sandbox, with an exact
# root-owned AppArmor allowlist on Ubuntu 24.04. Never disable the sandbox or
# change the machine-wide user-namespace restriction.
if [ -n "${OPENMAUSBOT_POSTINSTALL_TEST_ROOT:-}" ]; then
  if command -v realpath >/dev/null 2>&1; then
    # GNU realpath on Linux, BSD realpath on macOS (no -e)
    TEST_ROOT="$(realpath -- "$OPENMAUSBOT_POSTINSTALL_TEST_ROOT" 2>/dev/null || realpath -e -- "$OPENMAUSBOT_POSTINSTALL_TEST_ROOT" 2>/dev/null || python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' -- "$OPENMAUSBOT_POSTINSTALL_TEST_ROOT")"
  else
    TEST_ROOT="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' -- "$OPENMAUSBOT_POSTINSTALL_TEST_ROOT")"
  fi
  case "$TEST_ROOT" in
    /tmp/*|/private/tmp/*) APP_ROOT=$TEST_ROOT ;;
    *)
      echo "Atomic test install root must stay under /tmp" >&2
      exit 1
      ;;
  esac
  EXPECTED_OWNER="$(id -un):$(id -gn)"
  TEST_MODE=1
  APPARMOR_DIR=$APP_ROOT/test-system/apparmor.d
  APPARMOR_PARSER=$APP_ROOT/test-system/apparmor_parser
  APPARMOR_STATUS=$APP_ROOT/test-system/apparmor_status
  USERNS_RESTRICTION=$APP_ROOT/test-system/apparmor_restrict_unprivileged_userns
else
  APP_ROOT=/opt/Atomic
  EXPECTED_OWNER=root:root
  TEST_MODE=0
  APPARMOR_DIR=/etc/apparmor.d
  APPARMOR_PARSER=/sbin/apparmor_parser
  APPARMOR_STATUS=/sbin/apparmor_status
  USERNS_RESTRICTION=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
  if [ -L /opt ] || [ "$(stat -c '%U:%G:%a' -- /opt)" != root:root:755 ]; then
    echo "Atomic package ancestor is unsafe: /opt must be root:root 0755" >&2
    exit 1
  fi
fi

repair_directory() {
  target=$1
  if [ -L "$target" ] || [ ! -d "$target" ]; then
    echo "Atomic package directory is missing or unsafe: $target" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then chown root:root -- "$target"; fi
  chmod 0755 -- "$target"
  actual="$(stat -c '%U:%G:%a' -- "$target")"
  if [ "$actual" != "$EXPECTED_OWNER:755" ]; then
    echo "Atomic could not secure package directory: $target ($actual)" >&2
    exit 1
  fi
}

repair_executable() {
  target=$1
  if [ -L "$target" ] || [ ! -f "$target" ]; then
    echo "Atomic package executable is missing or unsafe: $target" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then chown root:root -- "$target"; fi
  chmod 0755 -- "$target"
  actual="$(stat -c '%U:%G:%a' -- "$target")"
  if [ "$actual" != "$EXPECTED_OWNER:755" ]; then
    echo "Atomic could not secure package executable: $target ($actual)" >&2
    exit 1
  fi
}

repair_chromium_sandbox() {
  target=$1
  if [ -L "$target" ] || [ ! -f "$target" ]; then
    echo "Atomic Chromium sandbox is missing or unsafe: $target" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then chown root:root -- "$target"; fi
  chmod 4755 -- "$target"
  actual="$(stat -c '%U:%G:%a' -- "$target")"
  if [ "$actual" != "$EXPECTED_OWNER:4755" ]; then
    echo "Atomic could not secure Chromium sandbox: $target ($actual)" >&2
    exit 1
  fi
}

secure_browser_tree() {
  # No symlinks or special files may redirect the package's privileged repair
  # outside this exact resource. Preserve executable bits on Chrome sidecars.
  unsafe=$(find "$BROWSER_ROOT" ! -type d ! -type f -print -quit)
  if [ -n "$unsafe" ]; then
    echo "Atomic browser resource is missing or unsafe: $unsafe" >&2
    exit 1
  fi
  unsafe=$(find "$BROWSER_ROOT" -type f -links +1 -print -quit)
  if [ -n "$unsafe" ]; then
    echo "Atomic browser resource has an unsafe hard link: $unsafe" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then
    find "$BROWSER_ROOT" -type d -exec chown root:root -- {} +
    find "$BROWSER_ROOT" -type f -exec chown root:root -- {} +
  fi
  find "$BROWSER_ROOT" -type d -exec chmod 0755 -- {} +
  find "$BROWSER_ROOT" -type f -exec chmod u-s,g-s,go-w,a+r -- {} +
  repair_executable "$BROWSER_ROOT/agent-browser"
  repair_executable "$BROWSER_ROOT/chrome/chrome-headless-shell-$CHROME_PLATFORM/chrome-headless-shell"
}

install_browser_apparmor_profile() {
  profile=$APP_ROOT/resources/openmausbot-browser.apparmor
  if [ -L "$profile" ] || [ ! -f "$profile" ] || [ "$(stat -c '%h' -- "$profile")" != 1 ]; then
    echo "Atomic browser AppArmor profile is missing or unsafe: $profile" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then chown root:root -- "$profile"; fi
  chmod 0644 -- "$profile"
  restricted=0
  if [ -f "$USERNS_RESTRICTION" ]; then
    # dash's read builtin reads one byte at a time. Numeric procfs sysctls
    # return EOF on the next read, before the newline, so set -e aborts the
    # install even after reading a valid digit. Read the value in one buffer.
    if ! restricted=$(cat -- "$USERNS_RESTRICTION"); then
      echo "Atomic could not read the browser user-namespace restriction." >&2
      exit 1
    fi
    case "$restricted" in
      0|1) ;;
      *)
        echo "Atomic browser user-namespace restriction is invalid; refusing unsafe sandbox setup." >&2
        exit 1
        ;;
    esac
  fi

  if [ ! -d "$APPARMOR_DIR" ] || [ ! -x "$APPARMOR_PARSER" ]; then
    if [ "$restricted" = 1 ]; then
      echo "Atomic needs apparmor and apparmor_parser to configure the browser sandbox on this host." >&2
      exit 1
    fi
    return
  fi
  # The policy directory belongs to the OS: validate it, never chmod it.
  if [ -L "$APPARMOR_DIR" ] || [ "$(stat -c '%U:%G:%a' -- "$APPARMOR_DIR")" != "$EXPECTED_OWNER:755" ]; then
    echo "Atomic AppArmor policy directory is unsafe: $APPARMOR_DIR" >&2
    exit 1
  fi
  target=$APPARMOR_DIR/openmausbot-browser
  if [ -L "$target" ] || { [ -e "$target" ] && [ ! -f "$target" ]; }; then
    echo "Atomic AppArmor profile target is unsafe: $target" >&2
    exit 1
  fi
  if [ "$TEST_MODE" -eq 0 ]; then
    install -o root -g root -m 0644 -- "$profile" "$target"
  else
    install -m 0644 -- "$profile" "$target"
  fi
  # Image builders stage policy for the target's next boot, not the host kernel.
  if [ "$TEST_MODE" -eq 0 ] && [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; then return; fi
  # Installed AppArmor tools do not mean the kernel module is enabled. Keep
  # policy for a future boot, but do not fail installation on an unrestricted
  # host booted with AppArmor disabled. A restricted host still fails closed.
  if [ ! -x "$APPARMOR_STATUS" ] || ! "$APPARMOR_STATUS" --enabled >/dev/null 2>&1; then
    if [ "$restricted" = 1 ]; then
      echo "Atomic cannot load its browser sandbox policy while AppArmor restrictions are active but AppArmor is unavailable." >&2
      exit 1
    fi
    return
  fi
  # Replace only our profile. Reloading all profiles or weakening the global
  # restriction would change unrelated applications' security settings.
  "$APPARMOR_PARSER" -r "$target"
}

CUA_ROOT=$APP_ROOT/resources/cua-linux-x64
repair_directory "$APP_ROOT"
repair_directory "$APP_ROOT/resources"
case "$(dpkg --print-architecture)" in
  amd64)
    CHROME_PLATFORM=linux64
    repair_directory "$CUA_ROOT"
    repair_executable "$CUA_ROOT/cua-driver"
    repair_executable "$CUA_ROOT/cua-cursor-theme"
    ;;
  arm64)
    CHROME_PLATFORM=linux-arm64
    if [ -e "$CUA_ROOT" ] || [ -L "$CUA_ROOT" ]; then
      echo "Atomic ARM64 must not contain the x64 computer driver" >&2
      exit 1
    fi
    ;;
  *) echo "Unsupported Atomic package architecture" >&2; exit 1 ;;
esac
repair_chromium_sandbox "$APP_ROOT/chrome-sandbox"
BROWSER_ROOT=$APP_ROOT/resources/browser-engine
repair_directory "$BROWSER_ROOT"
secure_browser_tree
install_browser_apparmor_profile

# Atomic terminal launcher: /usr/bin/atomic (symlink to bundled CLI)
# Preserve existing file; never overwrite a user-owned command; validate ancestors.
install_atomic_launcher() {
  SRC="$APP_ROOT/resources/atomic-cli/atomic"
  DST="/usr/bin/atomic"
  # Bundled CLI must be real file (not symlink outside tree).
  if [ ! -f "$SRC" ] || [ -L "$SRC" ]; then
    echo "Atomic CLI is missing at $SRC; skipping launcher install" >&2
    return 0
  fi
  # Repair CLI permissions if staged mode would have wrong mode; keep root owned.
  if [ "$TEST_MODE" -eq 0 ]; then chown root:root -- "$SRC" 2>/dev/null || true; fi
  chmod 0755 -- "$SRC"
  # Validate ancestors for privileged write.
  if [ -L "/usr/bin" ] || [ -L "/usr" ]; then
    echo "Atomic CLI ancestor is symlink; refusing to write $DST" >&2
    return 0
  fi
  # Preserve existing: file or symlink or other.
  if [ -e "$DST" ] || [ -L "$DST" ]; then
    if [ -L "$DST" ]; then
      TARGET="$(readlink "$DST" 2>/dev/null || true)"
      # If already our symlink, nothing to do.
      if [ "$TARGET" = "$SRC" ]; then return 0; fi
    fi
    echo "Preserving existing $DST; not overwriting Atomic launcher" >&2
    return 0
  fi
  # Safe install: directory must exist and be real.
  if [ ! -d "/usr/bin" ] || [ -L "/usr/bin" ]; then
    echo "Atomic CLI /usr/bin missing or unsafe; skipping" >&2
    return 0
  fi
  # Use unprivileged install helper that respects exact owner/mode.
  if [ "$TEST_MODE" -eq 0 ]; then
    # Atomic owns only this one symlink name; never use -f to clobber.
    if ln -s "$SRC" "$DST" 2>/dev/null; then
      chown -h root:root "$DST" 2>/dev/null || true
      echo "Installed Atomic terminal at $DST" >&2
    else
      echo "Could not install Atomic terminal at $DST (race?); preserving" >&2
    fi
  else
    # Test mode: mimic without privileged chown.
    if [ ! -e "$DST" ] && [ ! -L "$DST" ]; then
      ln -s "$SRC" "$DST" 2>/dev/null || true
      echo "Installed Atomic terminal at $DST (test)" >&2
    fi
  fi
}
install_atomic_launcher

# Repair bundled Atomic Engine tree modes without touching engine python payload perms beyond ensuring exec.
# Bundled engine lives at $APP_ROOT/resources/atomic-engine (unpackaged, outside ASAR).
if [ -d "$APP_ROOT/resources/atomic-engine" ] && [ ! -L "$APP_ROOT/resources/atomic-engine" ]; then
  if [ "$TEST_MODE" -eq 0 ]; then find "$APP_ROOT/resources/atomic-engine" -type d -exec chown root:root -- {} + 2>/dev/null || true; fi
  find "$APP_ROOT/resources/atomic-engine" -type d -exec chmod 0755 -- {} + 2>/dev/null || true
  # Ensure python binary is executable but keep other files not writable by group/other beyond a+r.
  if [ -f "$APP_ROOT/resources/atomic-engine/python/bin/python3" ]; then
    chmod 0755 -- "$APP_ROOT/resources/atomic-engine/python/bin/python3" 2>/dev/null || true
  fi
fi
