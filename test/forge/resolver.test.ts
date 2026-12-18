import { describe, expect, it, vi } from "vitest";
import { createUpgradeItemsAction } from "../../src/forge/actions";
import { pageView } from "../../src/forge/page";
import { handlers } from "../../src/forge/resolver";
import { JiraError } from "../../src/jira/port";
import { runScanEvent, type JobDeps, type ScanEventBody } from "../../src/jobs/scan-job";
import { Store } from "../../src/store/store";
import { FakeJira, FakeKvs } from "../helpers/jira";
import { fakeGitHub, SAMPLE_APP } from "../helpers/hosts";

const context = { extension: { project: { id: "10001", key: "SHOP", type: "software" } } };
type Perms = Partial<Record<"BROWSE_PROJECTS" | "CREATE_ISSUES" | "ADMINISTER_PROJECTS" | "ADMINISTER", boolean>>;

function setup(perms: Perms = { BROWSE_PROJECTS: true, CREATE_ISSUES: true, ADMINISTER_PROJECTS: true }) {
  const pushed: ScanEventBody[] = [];
  const jobs: JobDeps = {
    store: new Store(new FakeKvs()),
    jira: new FakeJira(),
    fetch: fakeGitHub("acme", "chat", SAMPLE_APP).fetch,
    queue: { push: async (events) => void pushed.push(...events.map((e) => e.body)) },
    now: () => new Date("2026-11-13T12:00:00Z"),
  };
  const asked: string[] = [];
  const userJira = {
    async myPermissions(projectId: string, keys: readonly string[]) {
      asked.push(projectId);
      return Object.fromEntries(keys.map((k) => [k, perms[k as keyof Perms] === true]));
    },
    async issueTypes() {
      return [{ id: "10002", name: "Task" }];
    },
    async projectByKey(key: string) {
      if (key !== "SHOP") throw new JiraError(404, "Jira couldn't find the project or work item");
      return { id: "10001", key, name: "Shop" };
    },
  };
  const h = handlers({ jobs: () => jobs, userJira: () => userJira, now: () => new Date("2026-11-13T12:00:00Z") });
  return { h, jobs, pushed, asked, userJira };
}

describe("project page resolver", () => {
  it("saves settings, queues a scan and shows the timeline once it ran", async () => {
    const { h, jobs, pushed } = setup();
    const saved = await h.saveSettings(context, { repos: "acme/chat", issueTypeId: "10002" });
    expect(saved).toMatchObject({ ok: true, data: { project: { id: "10001", key: "SHOP" }, issueTypes: [{ id: "10002" }], view: { settings: { repos: ["acme/chat"] } } } });

    expect(await h.scan(context, { sync: true })).toEqual({ ok: true, data: { queued: ["acme/chat"], skipped: [] } });
    expect((await h.getView(context)) as unknown).toMatchObject({ ok: true, data: { busy: true, repos: [{ state: "queued" }] } });

    await runScanEvent(jobs, pushed[0]!);
    const page = await h.getPage(context);
    if (!page.ok) throw new Error(page.error.message);
    const { view } = page.data;
    expect(view.busy).toBe(false);
    expect(view.repos[0]).toMatchObject({ repo: "acme/chat", state: "done", commit: "aaaaaaa", partial: false });
    expect(view.repos[0]!.syncSummary!.created.length).toBe(view.repos[0]!.items.length);
    const rows = view.timeline.map((r) => `${r.date} ${r.name}`);
    expect(rows[0]).toBe("2026-12-01 Prisma Accelerate shuts down");
    expect(rows).toContain("2027-01-14 GPT-4o and GPT-4.1 shut down");
    expect(view.timeline.find((r) => r.id === "gpt-4o")).toMatchObject({ daysLeft: 62, inEffect: false, repos: ["acme/chat"] });
  });

  it("lets only admins change settings and only creators sync", async () => {
    const viewer = setup({ BROWSE_PROJECTS: true });
    expect(await viewer.h.saveSettings(context, { repos: "acme/chat" })).toEqual({ ok: false, error: { kind: "forbidden", message: expect.stringMatching(/project admins/) } });
    expect(await viewer.h.scan(context, { sync: true })).toEqual({ ok: false, error: { kind: "forbidden", message: expect.stringMatching(/Create work items/) } });
    expect(await setup({}).h.getPage(context)).toMatchObject({ ok: false, error: { kind: "forbidden" } });
    expect((await setup({ ADMINISTER: true, BROWSE_PROJECTS: true }).h.saveSettings(context, { repos: "acme/chat" })).ok).toBe(true);
  });

  it("takes the project from the page context only", async () => {
    const { h, asked } = setup();
    expect(await h.getPage({})).toMatchObject({ ok: false, error: { kind: "input" } });
    await h.saveSettings(context, { repos: "acme/chat", projectId: "666" });
    expect(asked.every((id) => id === "10001")).toBe(true);
  });

  it("rejects a work type the project doesn't have, and forgets scans of removed repos", async () => {
    const { h, jobs, pushed } = setup();
    expect(await h.saveSettings(context, { repos: "acme/chat", issueTypeId: "999" })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/work type/) } });
    await h.saveSettings(context, { repos: "acme/chat" });
    await h.scan(context, {});
    await runScanEvent(jobs, pushed[0]!);
    await h.saveSettings(context, { repos: "acme/other" });
    expect(await jobs.store.scan("10001", "acme/chat")).toBeUndefined();
  });

  it("still loads the page when Jira won't list the work types", async () => {
    const { h, userJira } = setup();
    userJira.issueTypes = async () => Promise.reject(new JiraError(503, "Jira is unavailable"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await h.getPage(context)).toMatchObject({ ok: true, data: { issueTypes: [], issueTypesError: expect.stringMatching(/work types/) } });
    log.mockRestore();
  });

  it("asks for a repo or a work type before queueing", async () => {
    const { h } = setup();
    expect(await h.scan(context, {})).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Add a repository/) } });
    await h.saveSettings(context, { repos: "acme/chat" });
    expect(await h.scan(context, { sync: true })).toMatchObject({ ok: false, error: { message: expect.stringMatching(/work type/) } });
  });
});

describe("create-upgrade-items action", () => {
  it("queues a sync for the project's repos, checking the caller's permission", async () => {
    const { h, jobs, userJira, pushed } = setup();
    await h.saveSettings(context, { repos: "acme/chat,acme/api", issueTypeId: "10002" });
    const deps = { jobs: () => jobs, userJira: () => userJira };
    expect(await createUpgradeItemsAction({ projectKey: "shop", repo: "https://github.com/acme/chat" }, deps)).toMatchObject({ project: "SHOP", queued: ["acme/chat"] });
    expect(pushed).toMatchObject([{ repo: "acme/chat", sync: true }]);
    expect(await createUpgradeItemsAction({ projectKey: "SHOP", repo: "acme/nope" }, deps)).toEqual({ error: { kind: "input", message: expect.stringMatching(/isn't one of SHOP's repositories/) } });
    expect(await createUpgradeItemsAction({ projectKey: "NOPE" }, deps)).toEqual({ error: { kind: "not-found", message: expect.any(String) } });
    expect(await createUpgradeItemsAction({}, deps)).toMatchObject({ error: { kind: "input" } });
  });

  it("takes the project from the Rovo context when no key is named, and checks the caller on it", async () => {
    const { jobs, userJira, asked } = setup();
    const deps = { jobs: () => jobs, userJira: () => userJira };
    await jobs.store.saveSettings({ projectId: "10001", projectKey: "SHOP", repos: ["acme/chat"], bufferDays: 14, issueTypeId: "10002", autoSync: false, updatedAt: "" });
    const fromJira = { context: { cloudId: "c", jira: { projectKey: "shop", projectId: "10001", resourceType: "issue" } } };
    expect(await createUpgradeItemsAction(fromJira, deps)).toMatchObject({ project: "SHOP", queued: ["acme/chat"] });
    expect(asked).toEqual(["10001"]);
    expect(await createUpgradeItemsAction({ ...fromJira, projectKey: "NOPE" }, deps)).toMatchObject({ error: { kind: "not-found" } });
    expect(await createUpgradeItemsAction({ projectKey: "SHOP; DROP" }, deps)).toMatchObject({ error: { kind: "input", message: expect.stringMatching(/doesn't look like a Jira project key/) } });
  });

  it("refuses a caller without Create work items", async () => {
    const { jobs, userJira } = setup({ BROWSE_PROJECTS: true });
    expect(await createUpgradeItemsAction({ projectKey: "SHOP" }, { jobs: () => jobs, userJira: () => userJira })).toMatchObject({ error: { kind: "forbidden" } });
  });
});

describe("pageView", () => {
  it("lists repos never scanned and an empty timeline", () => {
    const view = pageView({ projectId: "1", projectKey: "S", repos: ["a/b"], bufferDays: 14, issueTypeId: null, autoSync: false, updatedAt: "" }, [], new Date("2026-11-13T12:00:00Z"));
    expect(view).toMatchObject({ busy: false, timeline: [], repos: [{ repo: "a/b", state: "never", items: [] }] });
  });

  it("stops waiting for a scan that stopped reporting", () => {
    const settings = { projectId: "1", projectKey: "S", repos: ["a/b"], bufferDays: 14, issueTypeId: null, autoSync: false, updatedAt: "" };
    const scan = { repo: "a/b", state: "running" as const, trigger: "user" as const, sync: false, queuedAt: "2026-11-13T11:00:00Z", startedAt: "2026-11-13T11:01:00Z" };
    expect(pageView(settings, [scan], new Date("2026-11-13T11:10:00Z"))).toMatchObject({ busy: true, repos: [{ state: "running" }] });
    expect(pageView(settings, [scan], new Date("2026-11-13T12:00:00Z"))).toMatchObject({ busy: false, repos: [{ state: "stalled" }] });
  });
});
