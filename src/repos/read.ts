import { RepoError } from "./errors";
import type { LoadedRepo, RepoSource } from "./loaded";
import { GITHUB_LIMITS, planReads, type Limits, type TreeEntry } from "../scanner/lib/select";

/** The part of a response the loaders read. Both `fetch` from @forge/api and the global fetch satisfy it. */
export interface HttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null; has(name: string): boolean };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

/** The fetch the loaders use: `fetch` from @forge/api in the app, a stub in tests. GET only. */
export type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<HttpResponse>;

/** How many file downloads run at once. */
const CONCURRENCY = 6;
/** Above this share of failed downloads the scan stops: the report would say too little to be trusted. */
const MAX_UNREADABLE = 0.2;

export interface Listing {
  source: RepoSource;
  entries: TreeEntry[];
  truncated: boolean;
}

/**
 * Plans which files to read from a listing, downloads them (each failure retried once) and returns what the
 * checkers need. `download` throws RepoError for host answers; anything else is a bug and propagates.
 */
export async function readListing(
  name: string,
  listing: Listing,
  download: (path: string) => Promise<string>,
  limits: Limits = GITHUB_LIMITS,
): Promise<LoadedRepo> {
  const plan = planReads(listing.entries, limits);
  const texts = new Map<string, string>();
  const unreadable: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < plan.read.length) {
      const { path } = plan.read[next++]!;
      try {
        texts.set(path, await download(path));
      } catch (first) {
        if (!(first instanceof RepoError)) throw first;
        try {
          texts.set(path, await download(path));
        } catch (err) {
          if (!(err instanceof RepoError)) throw err;
          unreadable.push(path);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plan.read.length) }, worker));
  if (unreadable.length > Math.max(1, plan.read.length * MAX_UNREADABLE)) {
    throw new RepoError("network", `${unreadable.length} of ${plan.read.length} files couldn't be downloaded. Try the scan again in a few minutes.`);
  }
  return {
    name,
    source: listing.source,
    paths: listing.entries.map((e) => e.path).sort(),
    texts,
    plan,
    listTruncated: listing.truncated,
    unreadable: unreadable.sort(),
  };
}

/** Calls fetch and turns a thrown network error into a RepoError naming the host. */
export async function request(fetchImpl: Fetch, url: string, init?: { headers?: Record<string, string> }): Promise<HttpResponse> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new RepoError("network", `Couldn't reach ${new URL(url).host}. Try again in a minute.`);
  }
}

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
