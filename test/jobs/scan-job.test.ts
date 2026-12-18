import { describe, expect, it, vi } from "vitest";
import { JiraError } from "../../src/jira/port";
import { enqueueScans, isStale, rescanAll, runScanEvent, type JobDeps, type ScanEventBody } from "../../src/jobs/scan-job";
import type { Fetch } from "../../src/repos/read";
import { Store, validateSettings } from "../../src/store/store";
import { FakeJira, FakeKvs } from "../helpers/jira";
import { fakeGitHub, SAMPLE_APP } from "../helpers/hosts";

function setup(fetch: Fetch = fakeGitHub("acme", "chat", SAMPLE_APP).fetch) {
  const pushed: ScanEventBody[] = [];
  let now = new Date("2026-11-13T12:00:00Z");
  const deps: JobDeps = {
    store: new Store(new FakeKvs()),
    jira: new FakeJira(),
    fetch,
    queue: { push: async (events) => void pushed.push(...events.map((e) => e.body)) },
    now: () => now,
  };
  const advance = (ms: number) => (now = new Date(now.getTime() + ms));
  return { deps, pushed, jira: deps.jira as FakeJira, advance };
}

const settingsOf = (extra: object = {}) => validateSettings("10001", "SHOP", { repos: ["acme/chat"], issueTypeId: "10002", autoSync: true, ...extra }, "2026-11-13T00:00:00Z");

describe("scan jobs", () => {
  it("queues, scans and syncs: the weekly rescan creates the items once", async () => {
    const { deps, pushed, jira } = setup();
    await deps.store.saveSettings(settingsOf());
    expect(await rescanAll(deps)).toEqual({ projects: 1, queued: 1, skipped: 0, failed: 0 });
    expect(pushed).toEqual([{ projectId: "10001", repo: "acme/chat", sync: true, trigger: "schedule", queuedAt: "2026-11-13T12:00:00.000Z" }]);
    expect((await deps.store.scan("10001", "acme/chat"))?.state).toBe("queued");

    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "done" });
    const stored = (await deps.store.scan("10001", "acme/chat"))!;
    expect(stored).toMatchObject({ state: "done", syncSummary: { failed: [] } });
    expect(stored.syncSummary!.created.length).toBe(stored.result!.items.length);
    expect(jira.issues.length).toBe(stored.result!.items.length);
  });

  it("ignores a second firing of the weekly trigger and a redelivered event", async () => {
    const { deps, pushed, jira } = setup();
    await deps.store.saveSettings(settingsOf());
    await rescanAll(deps);
    await runScanEvent(deps, pushed[0]!);
    const created = jira.writes.length;
    expect(await rescanAll(deps)).toMatchObject({ queued: 0, skipped: 1 });
    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "skipped", reason: "already handled" });
    expect(jira.writes.length).toBe(created);
  });

  it("drops a stale event once a newer request replaced it", async () => {
    const { deps, pushed, advance } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" });
    advance(26 * 60_000);
    // Still waiting its turn behind other repos: not replaced yet.
    expect((await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" })).skipped).toEqual(["acme/chat"]);
    advance(100 * 60_000);
    await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" });
    expect(await runScanEvent(deps, pushed[0]!)).toMatchObject({ status: "skipped", reason: "a newer request replaced this one" });
    expect(await runScanEvent(deps, pushed[1]!)).toEqual({ status: "done" });
  });

  it("doesn't queue a repo twice while it runs, unless the second click asks for work items", async () => {
    const { deps, pushed } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" });
    expect(await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" })).toEqual({ queued: [], skipped: ["acme/chat"] });
    expect(await enqueueScans(deps, s, s.repos, { sync: true, trigger: "user" })).toEqual({ queued: ["acme/chat"], skipped: [] });
    expect(pushed.map((p) => p.sync)).toEqual([false, true]);
  });

  it("skips a repo removed from the settings after it was queued", async () => {
    const { deps, pushed } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" });
    await deps.store.saveSettings({ ...s, repos: ["acme/other"] });
    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "skipped", reason: "repo no longer configured" });
  });

  it("retries a rate-limited scheduled scan, and keeps the last good result when a user scan fails", async () => {
    const good = setup();
    const s = settingsOf({ autoSync: false });
    await good.deps.store.saveSettings(s);
    await enqueueScans(good.deps, s, s.repos, { sync: false, trigger: "user" });
    await runScanEvent(good.deps, good.pushed[0]!);
    const kept = (await good.deps.store.scan("10001", "acme/chat"))!.result!;

    good.deps.fetch = fakeGitHub("acme", "chat", {}, { rateLimited: true }).fetch;
    good.advance(21 * 3_600_000);
    await rescanAll(good.deps);
    const scheduled = good.pushed[1]!;
    expect(await runScanEvent(good.deps, scheduled, 0)).toMatchObject({ status: "retry" });
    expect((await good.deps.store.scan("10001", "acme/chat"))!.state).toBe("queued");
    expect(await runScanEvent(good.deps, scheduled, 2)).toEqual({ status: "failed" });
    const failed = (await good.deps.store.scan("10001", "acme/chat"))!;
    expect(failed).toMatchObject({ state: "failed", error: { kind: "rate-limited" } });
    expect(failed.result?.source.sha).toBe(kept.source.sha);
  });

  it("refuses to sync without a work type", async () => {
    const { deps, pushed, jira } = setup();
    const s = settingsOf({ issueTypeId: null });
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: true, trigger: "user" });
    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "failed" });
    expect((await deps.store.scan("10001", "acme/chat"))!.error?.message).toMatch(/work type/);
    expect(jira.writes).toEqual([]);
  });

  it("keeps a request queued while an older scan was running", async () => {
    const real = fakeGitHub("acme", "chat", SAMPLE_APP).fetch;
    const t = setup();
    const s = settingsOf();
    await t.deps.store.saveSettings(s);
    await enqueueScans(t.deps, s, s.repos, { sync: false, trigger: "user" });
    let upgraded = false;
    t.deps.fetch = async (url, init) => {
      if (!upgraded) {
        upgraded = true;
        t.advance(1000);
        // Someone asks for work items while the plain scan is still downloading.
        expect(await enqueueScans(t.deps, s, s.repos, { sync: true, trigger: "user" })).toMatchObject({ queued: ["acme/chat"] });
      }
      return real(url, init);
    };
    expect(await runScanEvent(t.deps, t.pushed[0]!)).toEqual({ status: "done" });
    const between = (await t.deps.store.scan("10001", "acme/chat"))!;
    expect(between).toMatchObject({ state: "queued", sync: true, queuedAt: t.pushed[1]!.queuedAt });
    expect(between.result).toBeDefined();
    expect(await runScanEvent(t.deps, t.pushed[1]!)).toEqual({ status: "done" });
    expect(t.jira.issues.length).toBeGreaterThan(0);
  });

  it("marks repos failed when the queue refuses the push", async () => {
    const { deps } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    deps.queue = { push: async () => Promise.reject(new Error("queue down")) };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" })).rejects.toThrow(/couldn't be queued/);
    log.mockRestore();
    expect((await deps.store.scan("10001", "acme/chat"))!).toMatchObject({ state: "failed", error: { kind: "network" } });
  });

  it("marks only the refused events failed when the queue takes part of a batch", async () => {
    const { deps } = setup();
    const s = { ...settingsOf(), repos: ["acme/chat", "acme/api"] };
    await deps.store.saveSettings(s);
    deps.queue = {
      push: async (events) => {
        const refused = events.filter((e) => e.body.repo === "acme/api").map((event) => ({ errorMessage: "limit", event }));
        throw Object.assign(new Error("partial"), { failedEvents: refused });
      },
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(enqueueScans(deps, s, s.repos, { sync: false, trigger: "user" })).rejects.toThrow(/1 of 2 scans couldn't be queued/);
    log.mockRestore();
    expect((await deps.store.scan("10001", "acme/chat"))!.state).toBe("queued");
    expect((await deps.store.scan("10001", "acme/api"))!.state).toBe("failed");
  });

  it("times a running scan from its start and lets a waiting one sit behind the project's other repos", () => {
    const now = new Date("2026-11-13T12:00:00Z");
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    expect(isStale({ state: "running", queuedAt: ago(60), startedAt: ago(5) }, now)).toBe(false);
    expect(isStale({ state: "running", queuedAt: ago(60), startedAt: ago(30) }, now)).toBe(true);
    expect(isStale({ state: "queued", queuedAt: ago(60) }, now)).toBe(false);
    expect(isStale({ state: "queued", queuedAt: ago(130) }, now)).toBe(true);
    expect(isStale({ state: "done", queuedAt: ago(500) }, now)).toBe(false);
  });

  it("carries ids a dead sync created into the next request", async () => {
    const { deps, pushed } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: true, trigger: "user" });
    const rec = (await deps.store.scan("10001", "acme/chat"))!;
    await deps.store.putScan("10001", { ...rec, state: "running", startedAt: new Date("2026-11-13T10:00:00Z").toISOString(), pendingCreated: ["901"] });
    expect((await enqueueScans(deps, s, s.repos, { sync: true, trigger: "user" })).queued).toEqual(["acme/chat"]);
    expect((await deps.store.scan("10001", "acme/chat"))!.pendingCreated).toEqual(["901"]);
    expect(pushed).toHaveLength(2);
  });

  it("doesn't duplicate items when a sync that died half way is delivered again", async () => {
    const { deps, pushed, jira } = setup();
    const s = settingsOf();
    await deps.store.saveSettings(s);
    await enqueueScans(deps, s, s.repos, { sync: true, trigger: "user" });
    // First delivery: created one item and its id was saved, then the function timed out (state stays "running").
    let calls = 0;
    const realCreate = jira.createIssue.bind(jira);
    jira.createIssue = async (issue) => {
      if (calls++ === 1) throw new JiraError(403, "stand-in for the function dying here");
      return realCreate(issue);
    };
    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "failed" });
    const rec = (await deps.store.scan("10001", "acme/chat"))!;
    expect(rec.pendingCreated).toHaveLength(1);
    expect(rec.syncSummary).toBeUndefined();
    await deps.store.putScan("10001", { ...rec, state: "running", error: undefined });
    for (const issue of jira.issues) jira.unindexed.add(issue.id);
    jira.createIssue = realCreate;

    expect(await runScanEvent(deps, pushed[0]!)).toEqual({ status: "done" });
    const fingerprints = jira.issues.map((i) => i.property!.fingerprint);
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });
});
