// First-run terminal launcher registration for DMG/ZIP (mac) and AppImage (linux).
// Never overwrites an existing file; never follows symlinked parents.
// AppImage persistent launcher is a copied file, not a symlink to a mount.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function safeParentDir(filePath, baseDir) {
  // Allow missing leaf directories (they will be mkdir'd). Reject any
  // existing ancestor that is a symlink between baseDir (if given) and
  // the file's parent — that's the attack against ~/.local/bin.
  // System-wide symlinks above baseDir like /var -> /private/var are ignored.
  let dir = path.dirname(filePath);
  const stop = baseDir ? path.resolve(baseDir) : path.parse(dir).root;
  // Walk from file's parent up to stop (inclusive)
  let cur = dir;
  while (true) {
    // Only check components that are at or below stop if stop is deep.
    // If cur is outside stop, skip when stop is not a prefix.
    const isUnderStop = baseDir ? (cur === stop || cur.startsWith(stop + path.sep)) : true;
    // For system root case, we already limit, but for baseDir case only check under base.
    if (isUnderStop || !baseDir) {
      try {
        const st = fs.lstatSync(cur);
        if (st.isSymbolicLink()) return false;
      } catch (e) {
        if (e && e.code !== "ENOENT") return false;
      }
    }
    if (cur === stop) break;
    // If we've walked above stop and stop is not root, stop.
    if (baseDir && cur === path.dirname(cur)) break;
    if (baseDir && !cur.startsWith(stop) && cur !== stop) {
      // We've walked past stop (e.g., /var above /Users), stop checking.
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
    if (baseDir && cur.length < stop.length) break;
  }
  return true;
}

export function atomicCliSource(resourcesPath) {
  return path.join(resourcesPath, "atomic-cli", "atomic");
}

export function desirableLinkPaths(platform = process.platform, homedir = os.homedir(), _env = process.env) {
  if (platform === "darwin") {
    // DMG/ZIP installs land in /Applications; terminal shim in ~/.local/bin (user-writable)
    // and also attempt /usr/local/bin via privileged helper (PKG does it). Here we only do user path.
    return [path.join(homedir, ".local", "bin", "atomic")];
  }
  if (platform === "linux") {
    // DEB already placed /usr/bin/atomic; AppImage and portable runs use ~/.local/bin
    return [path.join(homedir, ".local", "bin", "atomic")];
  }
  return [];
}

export function shouldInstallLauncher(source, dest, baseDir) {
  // Preserve any existing file/symlink/dir.
  try { fs.lstatSync(dest); return { install: false, reason: "exists" }; } catch {}
  // Source must be regular file, not symlink outside bundle.
  try {
    const st = fs.lstatSync(source);
    if (!st.isFile() || st.isSymbolicLink()) return { install: false, reason: "source-unsafe" };
  } catch { return { install: false, reason: "source-missing" }; }
  if (!safeParentDir(dest, baseDir)) return { install: false, reason: "parent-unsafe" };
  return { install: true };
}

export function installLauncher({ resourcesPath, platform = process.platform, homedir = os.homedir(), destOverride, isAppImage = Boolean(process.env.APPIMAGE) }) {
  const source = atomicCliSource(resourcesPath);
  const dests = destOverride ? [destOverride] : desirableLinkPaths(platform, homedir);
  const results = [];
  for (const dest of dests) {
    const dec = shouldInstallLauncher(source, dest, homedir);
    if (!dec.install) { results.push({ dest, skipped: dec.reason }); continue; }
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
    } catch {}
    if (!safeParentDir(dest, homedir)) { results.push({ dest, skipped: "parent-unsafe-after-mkdir" }); continue; }
    try {
      if (isAppImage) {
        // Copy, not symlink — mount is transient.
        fs.copyFileSync(source, dest);
        fs.chmodSync(dest, 0o755);
        results.push({ dest, installed: "copy" });
      } else {
        // macOS DMG/ZIP: symlink is persistent (/Applications path stable)
        fs.symlinkSync(source, dest);
        results.push({ dest, installed: "symlink" });
      }
    } catch (e) {
      results.push({ dest, error: e.message });
    }
  }
  return results;
}

export function removeOnlyOurLauncher({ resourcesPath, dest, platform = process.platform, homedir = os.homedir() }) {
  const source = atomicCliSource(resourcesPath);
  const target = dest ?? desirableLinkPaths(platform, homedir)[0];
  if (!target) return false;
  try {
    const st = fs.lstatSync(target);
    if (!st.isSymbolicLink()) {
      // For AppImage copies, check content matches source (not just symlink).
      if (st.isFile()) {
        const a = fs.readFileSync(source);
        const b = fs.readFileSync(target);
        if (a.equals(b)) { fs.rmSync(target); return true; }
        return false;
      }
      return false;
    }
    const link = fs.readlinkSync(target);
    // Only remove if it points exactly at our source
    if (link === source) { fs.rmSync(target); return true; }
    return false;
  } catch { return false; }
}

/**
 * Terminal "atomic" at app start: DMG/ZIP on macOS and AppImage on Linux get a
 * user-local launcher. PKG (/usr/local/bin) and DEB (/usr/bin) link it as root,
 * and the Windows installer puts resources\atomic-cli on the user's PATH
 * (build/installer.nsh), so nothing happens here on Windows. Never throws.
 */
export function registerAtomicLauncher(app, log, { platform = process.platform, resourcesPath = process.resourcesPath } = {}) {
  if (!app.isPackaged || (platform !== "darwin" && platform !== "linux")) return [];
  try {
    const results = installLauncher({ resourcesPath, platform });
    for (const r of results) log(`atomic launcher: ${r.dest} ${r.installed ?? r.skipped ?? r.error ?? ""}`);
    return results;
  } catch (error) {
    log(`atomic launcher not installed: ${error?.message ?? error}`);
    return [];
  }
}
