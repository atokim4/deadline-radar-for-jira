import type { ReadPlan } from "../scanner/lib/select";

/** Where a scanned repo came from, pinned to the commit that was read. */
export type RepoSource =
  | { kind: "github"; owner: string; repo: string; ref?: string; sha: string }
  | { kind: "bitbucket"; workspace: string; repo: string; ref?: string; sha: string };

/** What the checkers run on: every path in the repo, and the text of the files that were read. */
export interface LoadedRepo {
  name: string;
  source: RepoSource;
  paths: string[];
  texts: Map<string, string>;
  plan: ReadPlan;
  /** The file list itself was cut short by the host. */
  listTruncated: boolean;
  /** Files in the read plan that couldn't be downloaded, even after a retry. */
  unreadable: string[];
}

/** `github:owner/repo` or `bitbucket:workspace/repo`: the key a repo's findings and work items are stored under. */
export function repoKey(source: RepoSource): string {
  return source.kind === "github" ? `github:${source.owner}/${source.repo}` : `bitbucket:${source.workspace}/${source.repo}`;
}

/** A link to a file at the scanned commit, for work item descriptions. */
export function fileUrl(source: RepoSource, path: string, line?: number): string {
  const p = path.split("/").map(encodeURIComponent).join("/");
  if (source.kind === "github") return `https://github.com/${source.owner}/${source.repo}/blob/${source.sha}/${p}${line ? `#L${line}` : ""}`;
  return `https://bitbucket.org/${source.workspace}/${source.repo}/src/${source.sha}/${p}${line ? `#lines-${line}` : ""}`;
}
