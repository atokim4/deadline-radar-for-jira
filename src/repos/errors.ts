export type RepoErrorKind = "input" | "not-found" | "empty" | "rate-limited" | "network" | "http" | "too-big" | "forbidden";

/** A problem with reading a repo, with a message written for the person who asked for the scan. */
export class RepoError extends Error {
  constructor(
    readonly kind: RepoErrorKind,
    message: string,
    /** When a rate limit resets (ISO time), if the host said. */
    readonly retryAt?: string,
  ) {
    super(message);
    this.name = "RepoError";
  }
}
