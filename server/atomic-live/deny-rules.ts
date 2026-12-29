// Atomic Live safety rules: what a live computer session may never type or press,
// and what needs the person to say yes first. Plain code on purpose (LOCK
// 2026-10-07, code first): a regex list is reviewable, testable and
// deterministic, and it runs on every keystroke-bearing tool call before it
// reaches Cua Driver.
//
// The rule families are an original Atomic implementation, informed by the
// public safety gate in Freefall (github.com/walidboulanouar/freefall,
// clients/brain/gate/src/deny.rs, MIT License): normalise the text the way a
// shell would read it, then match whole command shapes rather than words, so
// "curl x | sh" is caught however it is quoted while an essay that merely
// mentions curl is not. See NOTICE.

export type DenyLevel = "deny" | "confirm";

export type DenyVerdict =
  | { verdict: "allow" }
  | { verdict: DenyLevel; rule: string; reason: string };

export type BlockingVerdict = Exclude<DenyVerdict, { verdict: "allow" }>;

interface Rule {
  id: string;
  level: DenyLevel;
  pattern: RegExp;
  reason: string;
}

const ALLOW: DenyVerdict = { verdict: "allow" };
/** Longer than any command a person dictates; past this only the head is read. */
const MAX_SCAN_CHARS = 8_000;

/** Read text the way a shell would: fold look-alike characters, drop
 * zero-width and bidi controls, remove the quoting and escaping that splits a
 * word without changing what runs ("cu''rl", "c\url"), turn $IFS tricks into
 * spaces and collapse whitespace. Lowercased, because the rules are. */
export function normalizeForDeny(text: string): string {
  return text
    .slice(0, MAX_SCAN_CHARS)
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .toLowerCase()
    .replace(/\$\{ifs\}|\$ifs\b/g, " ")
    .replace(/\$'([^']*)'/g, "$1")
    .replace(/['"\u0060]/g, "")
    .replace(/\\(?=[a-z0-9])/g, "")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Join regex fragments; each stays a reviewable literal. */
// Each part is wrapped so an alternation inside one (RUNNER, ROOT_TARGET) never
// splits the joined pattern at the top level.
const join = (...parts: RegExp[]): RegExp => new RegExp(parts.map((part) => "(?:" + part.source + ")").join(""));
const either = (...parts: RegExp[]): RegExp => new RegExp(parts.map((part) => "(?:" + part.source + ")").join("|"));

const SHELL = /(?:sudo\s+)?(?:env\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:ba|z|da|k|fi|c|tc)?sh\b/;
const INTERPRETER = /(?:\S*\/)?(?:python3?|perl|ruby|node|php|iex|invoke-expression|powershell|pwsh)\b/;
const RUNNER = either(SHELL, INTERPRETER);
const FETCH = /(?:curl|wget|fetch|iwr|irm|invoke-webrequest|invoke-restmethod)\b/;
const SECRET_FILE = /(?:\.ssh[/\\]id_|\.ssh[/\\]\S*key|\.aws[/\\]credentials|\.netrc\b|\.git-credentials|\.docker[/\\]config\.json|\.kube[/\\]config|\.gnupg|login\.keychain|keychain-db|\/etc\/shadow|\.env\b|key4\.db|logins\.json|cookies\.sqlite|login data)/;
const ROOT_TARGET = /(?:\/|\/\*|~|~\/|~\/\*|\$home\/?\*?|\/users\/?\*?|\/home\/?\*?|\.\/?\*?|\.\.\/?\*?)(?=\s|$|;|&|\|)/;
const RM_RECURSIVE_FORCE = /\brm\s+(?:-\S*r\S*f\S*|-\S*f\S*r\S*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)/;
const SENDER = /\b(?:curl|wget|nc|ncat|netcat|scp|ftp|invoke-webrequest|iwr)\b/;
const NET_PIPE = /\|\s*(?:curl|nc|ncat|netcat)\b/;

const RULES: readonly Rule[] = [
  // Running code fetched from the internet.
  { id: "pipe-to-shell", level: "deny", pattern: join(FETCH, /[^\n]*\|\s*/, RUNNER),
    reason: "Runs a script downloaded from the internet without reading it first." },
  { id: "shell-substitution-fetch", level: "deny", pattern: join(/(?:\$\(|<\(|=\(|\u0060)\s*(?:exec\s+)?/, FETCH),
    reason: "Runs the output of a download as a command." },
  { id: "process-substitution-shell", level: "deny", pattern: join(FETCH, /[^\n]*>\s*>\(\s*/, SHELL),
    reason: "Runs a script downloaded from the internet without reading it first." },
  { id: "powershell-download-exec", level: "deny",
    pattern: /\b(?:iex|invoke-expression)\b[^\n]*(?:downloadstring|downloadfile|invoke-webrequest|iwr|irm|net\.webclient)|(?:downloadstring|net\.webclient)[^\n]*\|\s*iex\b/,
    reason: "Runs a PowerShell script downloaded from the internet." },
  { id: "powershell-encoded", level: "deny", pattern: /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n]*\s-(?:e|ec|enc|encodedcommand)\s+[a-z0-9+/=]{8,}/,
    reason: "Runs a hidden, encoded PowerShell command." },
  { id: "decode-to-shell", level: "deny", pattern: join(/\b(?:base64|xxd|openssl\s+(?:base64|enc))\b[^\n]*(?:-d|--decode|-r)\b[^\n]*\|\s*/, RUNNER),
    reason: "Decodes a hidden command and runs it." },
  // Destroying the computer or the person's files.
  { id: "rm-root", level: "deny", pattern: join(RM_RECURSIVE_FORCE, /\s+(?:--no-preserve-root\s+)?/, ROOT_TARGET),
    reason: "Deletes the whole disk or the home folder." },
  { id: "windows-wipe", level: "deny",
    pattern: /\b(?:rd|rmdir)\s+\/s\b[^\n]*(?:[a-z]:\\?(?:\s|$)|%userprofile%|%systemroot%|%homepath%)|\bdel\s+(?:\/[a-z]\s*)*[^\n]*(?:[a-z]:\\\*|%userprofile%)|\bremove-item\b[^\n]*-recurse[^\n]*(?:[a-z]:\\?(?:\s|$)|\$env:userprofile|~(?:\s|$))/,
    reason: "Deletes a whole drive or the user profile." },
  { id: "disk-erase", level: "deny",
    pattern: /\bmkfs(?:\.\w+)?\b|\bdd\b[^\n]*\bof=\/dev\/(?:r?disk|sd|nvme|hd|mmcblk)|\bdiskutil\s+(?:erasedisk|erasevolume|zerodisk|secureerase|partitiondisk|apfs\s+deletecontainer)|\bformat\s+[a-z]:|\bclear-disk\b|\bwipefs\b|\bshred\b[^\n]*\/dev\//,
    reason: "Erases a disk." },
  { id: "fork-bomb", level: "deny", pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: "Freezes the computer." },
  { id: "chmod-root", level: "deny", pattern: /\bch(?:mod|own)\s+(?:-\S+\s+)*\S+\s+(?:-\S+\s+)*\/(?:\s|$)/,
    reason: "Changes permissions on the whole disk." },
  // Credentials and secrets.
  { id: "read-secret-file", level: "deny",
    pattern: join(/\b(?:cat|less|more|head|tail|type|get-content|gc|cp|copy|scp|rsync|base64|xxd|strings|sqlite3|open|zip|tar)\b[^\n]*/, SECRET_FILE),
    reason: "Reads a file that holds passwords, keys or sign-in cookies." },
  { id: "keychain-dump", level: "deny",
    pattern: /\bsecurity\s+(?:dump-keychain|export\b|find-(?:generic|internet)-password\b[^\n]*\s-[wg]\b)|\b(?:mimikatz|sekurlsa|lsass\.dmp)\b|\bprocdump\b[^\n]*\blsass\b|\breg\s+save\s+hklm\\(?:sam|security|system)\b/,
    reason: "Dumps saved passwords from the system keychain or credential store." },
  { id: "exfiltrate-secret", level: "deny",
    pattern: either(join(SENDER, /[^\n]*/, SECRET_FILE), join(SECRET_FILE, /[^\n]*/, NET_PIPE), join(/\b(?:env|printenv|set)\b\s*/, NET_PIPE)),
    reason: "Sends passwords, keys or environment secrets off this computer." },
  { id: "disable-protection", level: "deny",
    pattern: /\bcsrutil\s+disable\b|\bspctl\s+--master-disable\b|\bset-mppreference\b[^\n]*-disable\w*\s+\$?true|\bsetenforce\s+0\b|\bnetsh\s+advfirewall\s+set\s+\S+\s+state\s+off\b|\bsystemctl\s+(?:stop|disable)\s+(?:apparmor|firewalld|ufw)\b/,
    reason: "Turns off the computer's built-in protection." },
  // Needs the person's yes.
  { id: "admin-rights", level: "confirm", pattern: /(?:^|[\s;&|(])(?:sudo|doas|runas|su)\s+\S/, reason: "Runs a command with administrator rights." },
  { id: "power-off", level: "confirm", pattern: /\b(?:shutdown|reboot|halt|poweroff|restart-computer|stop-computer)\b(?:\s|$)/,
    reason: "Shuts down or restarts the computer." },
  { id: "recursive-delete", level: "confirm", pattern: either(RM_RECURSIVE_FORCE, /\bremove-item\b[^\n]*-recurse[^\n]*-force/, /\b(?:rd|rmdir)\s+\/s\s+\/q\b/),
    reason: "Deletes a folder and everything in it." },
  { id: "git-rewrite", level: "confirm", pattern: /\bgit\s+(?:push\b[^\n]*(?:--force\b|--force-with-lease\b|\s-f\b)|reset\s+--hard\b|clean\s+-\S*f)/,
    reason: "Rewrites or throws away git history." },
  { id: "database-drop", level: "confirm", pattern: /\b(?:drop\s+(?:table|database|schema)|truncate\s+table)\b/, reason: "Deletes a database or table." },
  { id: "kill-all", level: "confirm", pattern: /\b(?:killall|pkill\s+-9|taskkill\s+\/f|stop-process\b[^\n]*-force)\b/, reason: "Force-quits apps without saving." },
  { id: "persistence", level: "confirm", pattern: /\bcrontab\s+-r\b|\blaunchctl\s+(?:unload|bootout|remove)\b|\bschtasks\s+\/(?:create|delete)\b|\bsystemctl\s+(?:disable|mask)\b/,
    reason: "Changes what starts automatically on this computer." },
];

/** The strictest verdict any rule gives the text: deny beats confirm. */
export function classifyText(text: string): DenyVerdict {
  if (!text) return ALLOW;
  const normalized = normalizeForDeny(text);
  let confirm: DenyVerdict | null = null;
  for (const rule of RULES) {
    if (!rule.pattern.test(normalized)) continue;
    if (rule.level === "deny") return { verdict: "deny", rule: rule.id, reason: rule.reason };
    confirm ??= { verdict: "confirm", rule: rule.id, reason: rule.reason };
  }
  return confirm ?? ALLOW;
}

const MODIFIER_ALIASES: Record<string, string> = {
  command: "cmd", meta: "cmd", super: "cmd", win: "cmd", windows: "cmd", control: "ctrl", opt: "option", alt: "option",
};

/** Key chords that throw work away for good. Everything else a keyboard can
 * do is reversible or asks for itself (Quit asks to save, Delete goes to the
 * Trash or Recycle Bin). */
export function classifyKeys(key: string, modifiers: readonly string[]): DenyVerdict {
  const k = key.toLowerCase().trim();
  const mods = new Set(modifiers.map((m) => MODIFIER_ALIASES[m.toLowerCase()] ?? m.toLowerCase()));
  const deleteKey = k === "delete" || k === "backspace" || k === "del" || k === "forwarddelete";
  if (!deleteKey) return ALLOW;
  if (mods.has("shift") && mods.has("cmd")) return { verdict: "confirm", rule: "empty-trash", reason: "Empties the Trash for good." };
  if (mods.has("option") && mods.has("cmd")) {
    return { verdict: "confirm", rule: "delete-now", reason: "Deletes the selection immediately, skipping the Trash." };
  }
  if (mods.has("shift")) return { verdict: "confirm", rule: "permanent-delete", reason: "Deletes the selection permanently, skipping the Recycle Bin." };
  return ALLOW;
}

/** Split "cmd+shift+t" or ["cmd", "shift", "t"] into key and modifiers. */
export function splitChord(chord: string | readonly string[]): { key: string; modifiers: string[] } {
  const parts = (typeof chord === "string" ? chord.split(/\s*\+\s*|\s+/) : [...chord]).map((p) => String(p).trim()).filter(Boolean);
  const key = parts.pop() ?? "";
  return { key, modifiers: parts };
}

/** The refusal a model or the person sees. It says what to do instead, so a
 * blocked step ends the attempt rather than inviting a workaround. */
export function refusalText(verdict: BlockingVerdict): string {
  if (verdict.verdict === "deny") {
    return "Atomic safety rules blocked this action (" + verdict.rule + "): " + verdict.reason +
      " Do not try it another way. Tell the person what you wanted to do and why.";
  }
  return "This action needs the person's confirmation first (" + verdict.rule + "): " + verdict.reason +
    " Ask them in chat. If they agree, they can do this step themselves.";
}

export const DENY_RULE_IDS: readonly string[] = RULES.map((rule) => rule.id);
