import { RepoError } from "./errors";
import type { RepoRef } from "./input";
import type { LoadedRepo } from "./loaded";
import { encodePath, type Fetch, readListing, request } from "./read";
import type { Limits, TreeEntry } from "../scanner/lib/select";

type BitbucketRef = Extract<RepoRef, { kind: "bitbucket" }>;

export const BITBUCKET_API = "https://api.bitbucket.org/2.0";
export const BITBUCKET_WEB = "https://bitbucket.org";

/** Listing pages (100 entries each) read before the file list counts as cut short. */
export const MAX_LIST_PAGES = 20;
/** Nested folders the recursive `src` listing goes into. */
const MAX_DEPTH = 25;

interface SrcPage {
  values?: { path: string; type: string; size?: number }[];
  next?: string;
}

/**
 * Public Bitbucket Cloud repos over the anonymous REST API. A Jira app can't use Forge's Bitbucket product API
 * (cross-app access for Bitbucket is limited to the Global Apps EAP), so private repos stay out of scope for now.
 */
export async function loadBitbucket(ref: BitbucketRef, opts: { fetch: Fetch; limits?: Limits }): Promise<LoadedRepo> {
  const name = `${ref.workspace}/${ref.repo}`;
  const base = `${BITBUCKET_API}/repositories/${encodeURIComponent(ref.workspace)}/${encodeURIComponent(ref.repo)}`;
  const get = async (url: string) => {
    const res = await request(opts.fetch, url, { headers: { Accept: "application/json" } });
    if (res.status === 429) throw new RepoError("rate-limited", "Bitbucket's limit for anonymous requests is used up. Scan again in an hour.");
    return res;
  };

  let revision = ref.ref;
  if (!revision) {
    const repo = await get(`${base}?fields=mainbranch.name`);
    if (repo.status === 404 || repo.status === 403) throw new RepoError("not-found", `Bitbucket has no public repository ${name}. It may be private or misspelled.`);
    if (!repo.ok) throw new RepoError("http", `Bitbucket answered ${repo.status} for ${name}. Try again in a minute.`);
    revision = ((await repo.json()) as { mainbranch?: { name?: string } }).mainbranch?.name;
    if (!revision) throw new RepoError("empty", `${name} has no commits yet.`);
  }
  const commit = await get(`${base}/commit/${encodeURIComponent(revision)}?fields=hash`);
  if (commit.status === 404) throw new RepoError("not-found", `Bitbucket has no ${name} with a branch, tag or commit "${revision}", or the repository is private.`);
  if (!commit.ok) throw new RepoError("http", `Bitbucket answered ${commit.status} for ${name}. Try again in a minute.`);
  const sha = ((await commit.json()) as { hash?: string }).hash ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new RepoError("http", "Bitbucket sent an unexpected answer for the commit. Try again in a minute.");

  const entries: TreeEntry[] = [];
  let url: string | undefined = `${base}/src/${sha}/?max_depth=${MAX_DEPTH}&pagelen=100&fields=next,values.path,values.size,values.type`;
  let pages = 0;
  while (url && pages < MAX_LIST_PAGES) {
    // Only follow `next` links that stay on the API host (the response is data, not a place to send requests).
    if (!url.startsWith(`${BITBUCKET_API}/`)) throw new RepoError("http", "Bitbucket sent an unexpected page link.");
    const res = await get(url);
    if (!res.ok) throw new RepoError("http", `Bitbucket answered ${res.status} for the file list of ${name}.`);
    const page = (await res.json()) as SrcPage;
    for (const v of page.values ?? []) if (v.type === "commit_file") entries.push({ path: v.path, size: v.size ?? 0 });
    url = page.next;
    pages++;
  }

  const source = { kind: "bitbucket" as const, workspace: ref.workspace, repo: ref.repo, ref: ref.ref, sha };
  const raw = `${BITBUCKET_WEB}/${encodeURIComponent(ref.workspace)}/${encodeURIComponent(ref.repo)}/raw/${sha}`;
  return readListing(name, { source, entries, truncated: url !== undefined }, async (path) => {
    const res = await request(opts.fetch, `${raw}/${encodePath(path)}`);
    if (!res.ok) throw new RepoError("http", `bitbucket.org answered ${res.status} for ${path}.`);
    return res.text();
  }, opts.limits);
}
