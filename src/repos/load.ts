import { loadBitbucket } from "./bitbucket";
import { loadGitHub } from "./github";
import type { RepoRef } from "./input";
import type { LoadedRepo } from "./loaded";
import type { Fetch } from "./read";
import type { Limits } from "../scanner/lib/select";

export interface LoadOptions {
  fetch: Fetch;
  githubToken?: string;
  /** How many files to read; smaller for the 55-second actions than for the queue. */
  limits?: Limits;
}

export function loadRepo(ref: RepoRef, opts: LoadOptions): Promise<LoadedRepo> {
  return ref.kind === "github" ? loadGitHub(ref, { fetch: opts.fetch, token: opts.githubToken, limits: opts.limits }) : loadBitbucket(ref, { fetch: opts.fetch, limits: opts.limits });
}
