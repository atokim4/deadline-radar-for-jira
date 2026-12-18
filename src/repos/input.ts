import { RepoError } from "./errors";

/** A public repository named by the user, before anything is fetched. */
export type RepoRef =
  | { kind: "github"; owner: string; repo: string; ref?: string }
  | { kind: "bitbucket"; workspace: string; repo: string; ref?: string };

const GH_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GH_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const BB_SLUG = /^[A-Za-z0-9_.-]{1,62}$/;
const REF = /^[\w./-]{1,250}$/;

const HINT = "Use owner/repo, a github.com or bitbucket.org link, or bitbucket:workspace/repo.";

/**
 * Reads what people paste or what an agent passes: `owner/repo` (GitHub), `owner/repo@ref`,
 * `https://github.com/owner/repo[/tree/<ref>]`, `https://bitbucket.org/workspace/repo[/src/<ref>]`,
 * `bitbucket:workspace/repo`, and `.git` clone URLs of both.
 */
export function parseRepoInput(raw: unknown): RepoRef {
  if (typeof raw !== "string" || !raw.trim()) throw new RepoError("input", `Name a repository. ${HINT}`);
  let text = raw.trim();
  if (text.length > 400) throw new RepoError("input", `That is too long for a repository name. ${HINT}`);

  // Clone URLs copied from Bitbucket carry the user name: https://someone@bitbucket.org/...
  text = text.replace(/^(https?:\/\/)[\w.-]+@/i, "$1");
  let ref: string | undefined;
  const at = /^([^@\s]+)@([^\s:/][^\s]*)$/.exec(text);
  if (at && !/^git@/.test(text)) {
    text = at[1]!;
    ref = at[2];
  }

  let kind: RepoRef["kind"] = "github";
  text = text.replace(/^git@(github\.com|bitbucket\.org):/i, "https://$1/");
  if (/^bitbucket:/i.test(text)) {
    kind = "bitbucket";
    text = text.slice("bitbucket:".length);
  } else if (/^github:/i.test(text)) {
    text = text.slice("github:".length);
  } else if (/^(?:https?:\/\/)?(?:www\.)?bitbucket\.org\//i.test(text)) {
    kind = "bitbucket";
    text = text.replace(/^(?:https?:\/\/)?(?:www\.)?bitbucket\.org\//i, "");
  } else {
    text = text.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "");
  }
  if (/^[a-z]+:\/\//i.test(text) || /^[\w.-]+\.[a-z]{2,}\//i.test(text)) {
    throw new RepoError("input", "Only public github.com and bitbucket.org repositories can be scanned.");
  }

  const parts = text.split(/[?#]/)[0]!.split("/").filter(Boolean);
  const owner = parts[0];
  const repo = parts[1]?.replace(/\.git$/i, "");
  if (!owner || !repo) throw new RepoError("input", `"${raw.trim()}" doesn't look like a repository. ${HINT}`);
  const sub = parts[2];
  if (!ref && parts[3] && (kind === "github" ? ["tree", "blob", "commit"] : ["src", "commits", "branch"]).includes(sub!)) {
    ref = decodeURIComponent(parts[3]);
  }
  if (ref !== undefined && (!REF.test(ref) || ref.split("/").some((seg) => seg === "." || seg === ".." || seg === ""))) throw new RepoError("input", `"${ref}" isn't a valid branch, tag or commit.`);

  if (kind === "github") {
    if (!GH_OWNER.test(owner) || !GH_NAME.test(repo) || repo === "." || repo === "..") {
      throw new RepoError("input", `"${owner}/${repo}" isn't a valid GitHub repository name.`);
    }
    // Both hosts treat names case-insensitively; one spelling keeps one set of work items per repo.
    return { kind, owner: owner.toLowerCase(), repo: repo.toLowerCase(), ref };
  }
  if (!BB_SLUG.test(owner) || !BB_SLUG.test(repo) || [owner, repo].some((s) => s === "." || s === "..")) {
    throw new RepoError("input", `"${owner}/${repo}" isn't a valid Bitbucket repository name.`);
  }
  return { kind, workspace: owner.toLowerCase(), repo: repo.toLowerCase(), ref };
}

export const refLabel = (r: RepoRef): string =>
  `${r.kind === "github" ? `${r.owner}/${r.repo}` : `bitbucket:${r.workspace}/${r.repo}`}${r.ref ? `@${r.ref}` : ""}`;
