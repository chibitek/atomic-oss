import * as vscode from "vscode";

import type { WorkspaceContext } from "./message";

interface GitRepository {
  rootUri: vscode.Uri;
  state: { HEAD?: { name?: string }; remotes: Array<{ name: string; fetchUrl?: string; pushUrl?: string }> };
}

interface GitApi {
  repositories: GitRepository[];
}

function gitApi(): GitApi | undefined {
  try {
    const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>("vscode.git");
    return extension?.isActive ? extension.exports.getAPI(1) : undefined;
  } catch {
    return undefined;
  }
}

/** The workspace folder (for a file, the one holding it) and its git remote. */
export function workspaceContext(uri?: vscode.Uri): WorkspaceContext | undefined {
  const folder = (uri && vscode.workspace.getWorkspaceFolder(uri)) || vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;
  const context: WorkspaceContext = { folder: folder.uri.fsPath };
  const repos = gitApi()?.repositories ?? [];
  const target = uri ?? folder.uri;
  const repo = repos
    .filter((candidate) => target.fsPath === candidate.rootUri.fsPath || target.fsPath.startsWith(candidate.rootUri.fsPath + (process.platform === "win32" ? "\\" : "/")))
    .sort((a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length)[0];
  if (repo) {
    const remote = repo.state.remotes.find((entry) => entry.name === "origin") ?? repo.state.remotes[0];
    const url = remote?.fetchUrl ?? remote?.pushUrl;
    if (url) context.remote = url;
    if (repo.state.HEAD?.name) context.branch = repo.state.HEAD.name;
  }
  return context;
}
