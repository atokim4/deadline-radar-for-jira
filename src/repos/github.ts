import { RepoError } from "./errors";
import type { RepoRef } from "./input";
import type { LoadedRepo } from "./loaded";
import { encodePath, type Fetch, type HttpResponse, readListing, request } from "./read";
import type { Limits } from "../scanner/lib/select";

type GitHubRef = Extract<RepoRef, { kind: "github" }>;

export const GITHUB_API = "https://api.github.com";
export const GITHUB_RAW = "https://raw.githubusercontent.com";

export interface GitHubOptions {
  fetch: Fetch;
  /** A fine-grained read-only token raises the API limit from 60 to 5,000 requests an hour. */
  token?: string;
  limits?: Limits;
}

function rateReset(res: HttpResponse): string | undefined {
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  return Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : undefined;
}

/**
 * Two REST calls per scan (the commit, then its recursive tree) and the file texts from raw.githubusercontent.com,
 * which doesn't count against the API limit. Forge functions share outbound IPs, so an anonymous limit can be
 * used up by other apps: the error says when it resets.
 */
export async function loadGitHub(ref: GitHubRef, opts: GitHubOptions): Promise<LoadedRepo> {
  const name = `${ref.owner}/${ref.repo}`;
  const auth: Record<string, string> = opts.token ? { Authorization: `Bearer ${opts.token}` } : {};
  const api = async (path: string, accept: string) => {
    const res = await request(opts.fetch, `${GITHUB_API}${path}`, {
      headers: { Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "deadline-radar-forge", ...auth },
    });
    if ((res.status === 403 || res.status === 429) && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after"))) {
      const at = rateReset(res);
      throw new RepoError("rate-limited", `GitHub's API limit for this app is used up${at ? ` until ${at.slice(11, 16)} UTC` : ""}. Scan again after that.`, at);
    }
    return res;
  };

  const commit = await api(`/repos/${ref.owner}/${ref.repo}/commits/${encodeURIComponent(ref.ref ?? "HEAD")}`, "application/vnd.github.sha");
  if (commit.status === 404 || commit.status === 422) {
    throw new RepoError(
      "not-found",
      ref.ref ? `GitHub has no ${name} with a branch, tag or commit "${ref.ref}", or the repository is private.` : `GitHub has no public repository ${name}. It may be private or misspelled.`,
    );
  }
  if (commit.status === 409) throw new RepoError("empty", `${name} has no commits yet.`);
  if (!commit.ok) throw new RepoError("http", `GitHub answered ${commit.status} for ${name}. Try again in a minute.`);
  const sha = (await commit.text()).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new RepoError("http", "GitHub sent an unexpected answer for the commit. Try again in a minute.");

  const treeRes = await api(`/repos/${ref.owner}/${ref.repo}/git/trees/${sha}?recursive=1`, "application/vnd.github+json");
  if (!treeRes.ok) throw new RepoError("http", `GitHub answered ${treeRes.status} for the file list of ${name}.`);
  const body = (await treeRes.json()) as { tree?: { path: string; type: string; size?: number }[]; truncated?: boolean };
  const entries = (body.tree ?? []).filter((e) => e.type === "blob").map((e) => ({ path: e.path, size: e.size ?? 0 }));

  const source = { kind: "github" as const, owner: ref.owner, repo: ref.repo, ref: ref.ref, sha };
  return readListing(name, { source, entries, truncated: body.truncated === true }, async (path) => {
    const res = await request(opts.fetch, `${GITHUB_RAW}/${ref.owner}/${ref.repo}/${sha}/${encodePath(path)}`, { headers: auth });
    if (!res.ok) throw new RepoError("http", `raw.githubusercontent.com answered ${res.status} for ${path}.`);
    return res.text();
  }, opts.limits);
}
