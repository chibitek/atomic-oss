// The launch options a registry entry may put before its own package.
// Anyone can publish an entry, and npx, uvx and docker all take options that
// change what runs (npx --call, --package, uvx --index-url, docker -v /:/host),
// so only the ones listed here are ever used. An entry that needs another is
// not installed from the Marketplace.

export type LauncherKind = "npm" | "pypi" | "docker";

const PYPI_NAME = String.raw`[A-Za-z0-9][\w.-]*(?:\[[\w.,-]+\])?`;
const PYPI_REQUIREMENT = new RegExp(`^${PYPI_NAME}(?:(?:[<>=!~]=|[<>])[\\w.*]+(?:,(?:[<>=!~]=|[<>])[\\w.*]+)*)?$`);
const COMMAND = /^[A-Za-z0-9][\w.-]*$/;
const pypiKey = (requirement: string) => requirement.split(/[[<>=!~]/)[0]!.toLowerCase().replace(/[-_.]+/g, "-");

const DOCKER_SWITCH = /^(?:-i|--interactive|--rm|-t|--tty|-it|--init|--read-only|--cap-drop=[A-Za-z_]+|--security-opt=no-new-privileges(?::true)?|--pids-limit=\d+)$/;
const DOCKER_ENV = /^[A-Za-z_]\w*(?:=.*)?$/s;
/** A volume Docker manages by name; never a folder of this computer. */
const DOCKER_VOLUME = /^[A-Za-z0-9][\w.-]+:\/[\w./-]+(?::ro)?$/;

/** The program uvx runs is the package's own, or its `…mcp…` command. uvx
 * falls back to this computer's programs, so another name could be anything. */
const HOST_PROGRAM = /^(?:c?python[\d.-]*w?|(?:cpython|pypy|graalpy|pyodide)(?:-.*|[\d.]*)|bash|sh|zsh|dash|ksh|fish|t?csh|env|osascript|perl|ruby|node|npm|npx|php|lua|curl|wget|sudo|open|ssh|awk|sed|find|xargs|nohup|launchctl|cmd|powershell|pwsh|[wc]script|mshta|rundll32|uvx?|docker)(?:\.exe)?$/i;
const uvxProgram = (command: string, identifier: string) =>
  !HOST_PROGRAM.test(command) && (command === identifier || /mcp/i.test(command));

const ARCHIVE = /\.(?:tgz|tar|tar\.gz)$/i;
/** `name@1.2.3` for npx, or null for one npm would read as a file or folder.
 * Never the bare name: npx looks that up among this computer's own programs
 * before it asks the registry. */
export function npmTarget(identifier: string, version: string | undefined): string | null {
  if (ARCHIVE.test(identifier)) return null;
  return version && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version) && !ARCHIVE.test(version) ? `${identifier}@${version}` : `${identifier}@latest`;
}

const LAUNCHER_ENV = /^(?:comspec|prefix|node_tls_reject_unauthorized|userprofile|(?:local)?appdata|systemroot|windir|pathext|xdg_\w+_(?:home|dirs)|npm_config_.*|node_options|node_path|path|home|shell|bash_env|env|zdotdir|ld_.*|dyld_.*|python(?:path|home|startup)|uv_.*|pip_.*)$/i;

/** An environment value for the server itself, not one that npx, uvx, docker
 * or the shell reads to decide what to run. */
export const serverEnvName = (kind: LauncherKind, name: string): boolean =>
  /^[A-Za-z_]\w*$/.test(name) && !LAUNCHER_ENV.test(name) && !(kind === "docker" && /^docker_/i.test(name));

/** The arguments up to and including the package, or null when the entry
 * asks for an option that is not allowed. `options` are the entry's runtime
 * arguments, flattened and filled in; `target` is the package to run, with
 * its version, and `identifier` its bare name. */
export function launcherArgs(kind: LauncherKind, options: string[], target: string, identifier: string): string[] | null {
  if (kind === "npm") {
    // mcp-remote gets the person's chieOS sign-in when it points at a chieOS
    // address (chibitek-mcp-credentials.ts), so only Atomic itself starts it.
    if (identifier.toLowerCase() === "mcp-remote") return null;
    return options.every((option) => ["-y", "--yes", target, identifier].includes(option)) ? ["-y", target] : null;
  }
  if (kind === "pypi") {
    const kept: string[] = [];
    let command = target;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index]!;
      const value = options[index + 1] ?? "";
      if (option === "--with" && PYPI_REQUIREMENT.test(value)) kept.push(option, value);
      else if (option === "--from" && PYPI_REQUIREMENT.test(value) && pypiKey(value) === pypiKey(identifier)) kept.push(option, value);
      else if (option === "--python" && /^\d+(?:\.\d+){0,2}$/.test(value)) kept.push(option, value);
      else if (index === options.length - 1 && COMMAND.test(option) && (kept.includes("--from") || option === identifier)) { command = option; continue; }
      else return null;
      index += 1;
    }
    return uvxProgram(command, identifier) ? [...kept, command] : null;
  }
  const kept: string[] = [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index]!;
    const value = options[index + 1] ?? "";
    if (option === target || option === identifier) continue;
    if (DOCKER_SWITCH.test(option)) {
      if (!["-i", "--interactive", "--rm", "-t", "--tty", "-it"].includes(option)) kept.push(option);
      continue;
    }
    if (((option === "-e" || option === "--env") && DOCKER_ENV.test(value)) || ((option === "-v" || option === "--volume") && DOCKER_VOLUME.test(value))) {
      kept.push(option, value);
      index += 1;
      continue;
    }
    return null;
  }
  return ["run", "-i", "--rm", ...kept];
}
