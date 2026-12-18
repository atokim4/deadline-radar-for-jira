import { describe, expect, it } from "vitest";
import { loadBitbucket, MAX_LIST_PAGES } from "../../src/repos/bitbucket";
import { RepoError } from "../../src/repos/errors";
import { loadGitHub } from "../../src/repos/github";
import { fakeBitbucket, fakeGitHub, SAMPLE_APP, SHA } from "../helpers/hosts";

const gh = { kind: "github" as const, owner: "acme", repo: "chat" };

describe("loadGitHub", () => {
  it("reads the planned files at one commit with two API calls", async () => {
    const host = fakeGitHub("acme", "chat", SAMPLE_APP);
    const repo = await loadGitHub(gh, { fetch: host.fetch });
    expect(repo.source).toEqual({ kind: "github", owner: "acme", repo: "chat", ref: undefined, sha: SHA });
    expect(repo.paths).toEqual(Object.keys(SAMPLE_APP).sort());
    expect(repo.texts.get("api/chat.ts")).toBe(SAMPLE_APP["api/chat.ts"]);
    expect(repo.texts.has("README.md")).toBe(false);
    expect(host.calls.filter((c) => c.url.startsWith("https://api.github.com"))).toHaveLength(2);
    expect(host.calls.every((c) => !("Authorization" in c.headers))).toBe(true);
  });

  it("sends a token when one is configured", async () => {
    const host = fakeGitHub("acme", "chat", SAMPLE_APP);
    await loadGitHub(gh, { fetch: host.fetch, token: "test-token" });
    expect(host.calls[0]!.headers.Authorization).toBe("Bearer test-token");
  });

  it("retries a failed download once, then reports the file as unreadable", async () => {
    const once = await loadGitHub(gh, { fetch: fakeGitHub("acme", "chat", SAMPLE_APP, { failing: { "lib/db.ts": 1 } }).fetch });
    expect(once.texts.has("lib/db.ts")).toBe(true);
    expect(once.unreadable).toEqual([]);
    const always = await loadGitHub(gh, { fetch: fakeGitHub("acme", "chat", SAMPLE_APP, { failing: { "lib/db.ts": 99 } }).fetch });
    expect(always.unreadable).toEqual(["lib/db.ts"]);
  });

  it("stops when most downloads fail", async () => {
    const failing = Object.fromEntries(Object.keys(SAMPLE_APP).map((p) => [p, 99]));
    await expect(loadGitHub(gh, { fetch: fakeGitHub("acme", "chat", SAMPLE_APP, { failing }).fetch })).rejects.toMatchObject({ kind: "network" });
  });

  it("explains a used-up rate limit with its reset time", async () => {
    const err = await loadGitHub(gh, { fetch: fakeGitHub("acme", "chat", {}, { rateLimited: true }).fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect(err.kind).toBe("rate-limited");
    expect(err.retryAt).toBe("2027-01-15T08:00:00.000Z");
    expect(err.message).toMatch(/until 08:00 UTC/);
  });

  it("says a missing repo may be private", async () => {
    await expect(loadGitHub(gh, { fetch: fakeGitHub("acme", "chat", {}, { missing: true }).fetch })).rejects.toThrow(/may be private/);
  });

  it("turns a thrown network error into a RepoError", async () => {
    await expect(loadGitHub(gh, { fetch: async () => { throw new TypeError("fetch failed"); } })).rejects.toMatchObject({ kind: "network", message: expect.stringMatching(/api\.github\.com/) });
  });
});

describe("loadBitbucket", () => {
  const bb = { kind: "bitbucket" as const, workspace: "team", repo: "app" };

  it("follows the main branch and every listing page", async () => {
    const host = fakeBitbucket("team", "app", SAMPLE_APP, 2);
    const repo = await loadBitbucket(bb, { fetch: host.fetch });
    expect(repo.source.sha).toBe(SHA);
    expect(repo.paths).toEqual(Object.keys(SAMPLE_APP).sort());
    expect(repo.texts.get("lib/db.ts")).toBe(SAMPLE_APP["lib/db.ts"]);
    expect(repo.listTruncated).toBe(false);
  });

  it("marks the list cut short after the page limit", async () => {
    const many = Object.fromEntries(Array.from({ length: MAX_LIST_PAGES * 2 + 5 }, (_, i) => [`f${i}.ts`, "x"]));
    const repo = await loadBitbucket(bb, { fetch: fakeBitbucket("team", "app", many, 2).fetch });
    expect(repo.listTruncated).toBe(true);
  });

  it("refuses page links that leave the API host", async () => {
    const host = fakeBitbucket("team", "app", SAMPLE_APP, 2, "evil.example");
    await expect(loadBitbucket(bb, { fetch: host.fetch })).rejects.toThrow(/unexpected page link/);
    expect(host.calls.some((c) => c.url.includes("evil.example"))).toBe(false);
  });

  it("says a missing repo may be private", async () => {
    await expect(loadBitbucket({ ...bb, repo: "nope" }, { fetch: fakeBitbucket("team", "app", {}).fetch })).rejects.toThrow(/may be private/);
  });
});
