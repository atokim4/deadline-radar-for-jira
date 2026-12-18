import { describe, expect, it } from "vitest";
import { JiraError } from "../../src/jira/port";
import { contentHash, planSync, syncItems } from "../../src/jira/sync";
import { scanRepo, type ScanResult } from "../../src/scan/service";
import { adfText, FakeJira } from "../helpers/jira";
import { fakeGitHub, SAMPLE_APP } from "../helpers/hosts";

const TODAY = "2026-11-13";
const target = { projectId: "10001", issueTypeId: "10002" };
const scanOf = (files: Record<string, string>, opts: { today?: string; bufferDays?: number } = {}) =>
  scanRepo("acme/chat", { fetch: fakeGitHub("acme", "chat", files).fetch, today: opts.today ?? TODAY, bufferDays: opts.bufferDays ?? 14 });

describe("syncItems", () => {
  it("creates one labelled item per finding group with due date and property", async () => {
    const jira = new FakeJira();
    const scan = await scanOf(SAMPLE_APP);
    const summary = await syncItems(jira, target, scan);
    expect(summary.created).toHaveLength(scan.items.length);
    expect(summary.failed).toEqual([]);
    const gpt = jira.issues.find((i) => i.summary.startsWith("GPT-4o and GPT-4.1 shut down 2027-01-14"))!;
    const draft = scan.items.find((i) => i.summary === gpt.summary)!;
    expect(gpt.duedate).toBe("2026-12-31");
    expect(gpt.labels).toEqual(["deadline-radar", `dr-${draft.fingerprint}`]);
    expect(gpt.property).toEqual({ v: 1, fingerprint: draft.fingerprint, repo: "github:acme/chat", checker: "llm", file: "api/chat.ts", deadlineDate: "2027-01-14", hash: contentHash(draft) });
    expect(adfText(gpt.description)).toContain("api/chat.ts:4");
  });

  it("writes nothing when the same scan is synced twice (a repeated trigger or event)", async () => {
    const jira = new FakeJira();
    const scan = await scanOf(SAMPLE_APP);
    await syncItems(jira, target, scan);
    const writes = jira.writes.length;
    const again = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    expect(again).toMatchObject({ created: [], updated: [], unchanged: scan.items.length, gone: [] });
    expect(jira.writes.length).toBe(writes);
  });

  it("updates the same item when its lines move, instead of making a new one", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP));
    const before = jira.issues.length;
    const shifted = { ...SAMPLE_APP, "api/chat.ts": `// a comment\n${SAMPLE_APP["api/chat.ts"]}` };
    const summary = await syncItems(jira, target, await scanOf(shifted));
    expect(jira.issues.length).toBe(before);
    expect(summary.updated).toHaveLength(1);
    const gpt = jira.issues.find((i) => i.key === summary.updated[0])!;
    expect(adfText(gpt.description)).toContain("api/chat.ts:5");
  });

  it("comments once when a finding is fixed, and again only if it comes back", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP));
    const prisma = jira.issues.find((i) => i.summary.startsWith("Prisma Accelerate"))!;
    const { "lib/db.ts": _gone, ...fixed } = SAMPLE_APP;
    fixed["package.json"] = JSON.stringify({ name: "sample-chat", dependencies: { openai: "^5.0.0" } });

    const first = await syncItems(jira, target, await scanOf(fixed));
    expect(first.gone).toContain(prisma.key);
    expect(prisma.comments).toHaveLength(1);
    expect(adfText(prisma.comments[0])).toContain("no longer finds this");
    expect(prisma.property?.goneAt).toBe("a".repeat(40));
    expect(prisma.done).toBe(false);

    const second = await syncItems(jira, target, await scanOf(fixed));
    expect(second.gone).toEqual([]);
    expect(prisma.comments).toHaveLength(1);

    const back = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    expect(back.updated).toContain(prisma.key);
    expect(adfText(prisma.comments[1])).toContain("found this again");
    expect(prisma.property?.goneAt).toBeUndefined();
  });

  it("never reopens or edits an item the team closed, and reports it", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP));
    const gpt = jira.issues.find((i) => i.summary.startsWith("GPT-4o"))!;
    gpt.done = true;
    const shifted = { ...SAMPLE_APP, "api/chat.ts": `\n${SAMPLE_APP["api/chat.ts"]}` };
    const writes = jira.writes.length;
    const summary = await syncItems(jira, target, await scanOf(shifted));
    expect(summary.closedStillFound).toEqual([gpt.key]);
    expect(jira.writes.length).toBe(writes);
  });

  it("leaves out the due date when the create screen has no such field", async () => {
    const jira = new FakeJira();
    jira.dueDateOnScreen = false;
    const summary = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    expect(summary.dueDateUnavailable).toBe(true);
    expect(jira.issues.every((i) => i.duedate === undefined)).toBe(true);
  });

  it("keeps going past one rejected item but stops on a permission error", async () => {
    const jira = new FakeJira();
    jira.failOn = { match: /^Prisma.*lib\/db\.ts$/, error: new JiraError(400, "Jira answered 400 (summary: too long)") };
    const summary = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    expect(summary.failed).toEqual([{ summary: expect.stringMatching(/^Prisma/), message: expect.stringMatching(/400/) }]);
    expect(summary.created.length).toBeGreaterThan(0);

    const denied = new FakeJira();
    denied.failOn = { match: /./, error: new JiraError(403, "no permission") };
    await expect(syncItems(denied, target, await scanOf(SAMPLE_APP))).rejects.toThrow("no permission");
  });
});

describe("syncItems after review", () => {
  it("doesn't rewrite items every day inside the buffer window", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP, { today: "2026-12-20" }));
    const writes = jira.writes.length;
    const next = await syncItems(jira, target, await scanOf(SAMPLE_APP, { today: "2026-12-21" }));
    expect(next.updated).toEqual([]);
    expect(jira.writes.length).toBe(writes);
  });

  it("keeps a due date the team changed, and moves it only when the vendor date moves", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP));
    const gpt = jira.issues.find((i) => i.summary.startsWith("GPT-4o"))!;
    gpt.duedate = "2026-11-30";
    const shifted = { ...SAMPLE_APP, "api/chat.ts": `\n${SAMPLE_APP["api/chat.ts"]}` };
    await syncItems(jira, target, await scanOf(shifted));
    expect(gpt.duedate).toBe("2026-11-30");

    gpt.property = { ...gpt.property!, deadlineDate: "2026-12-31", hash: "old" };
    await syncItems(jira, target, await scanOf(shifted));
    expect(gpt.duedate).toBe("2026-12-31");
  });

  it("retries an edit without the due date when the edit screen lacks the field", async () => {
    const jira = new FakeJira();
    await syncItems(jira, target, await scanOf(SAMPLE_APP));
    const gpt = jira.issues.find((i) => i.summary.startsWith("GPT-4o"))!;
    gpt.property = { ...gpt.property!, deadlineDate: null, hash: "old" };
    jira.dueDateOnEditScreen = false;
    const summary = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    expect(summary).toMatchObject({ updated: [gpt.key], failed: [] });
  });

  it("finds items Jira's search hasn't indexed yet through the reconcile ids", async () => {
    const jira = new FakeJira();
    const first = await syncItems(jira, target, await scanOf(SAMPLE_APP));
    for (const id of first.createdIds) jira.unindexed.add(id);
    const count = jira.issues.length;
    const again = await syncItems(jira, target, await scanOf(SAMPLE_APP), { reconcileIds: first.createdIds });
    expect(again.created).toEqual([]);
    expect(jira.issues.length).toBe(count);
  });
});

describe("planSync", () => {
  const scan = (items: ScanResult["items"], extra: Partial<ScanResult> = {}) => ({
    repo: "github:acme/chat",
    items,
    partial: false,
    checkersRun: [{ id: "llm" as const, name: "", findings: 0, notes: [] }],
    notUsed: [] as ScanResult["notUsed"],
    readPaths: ["a.ts"],
    listedPaths: ["a.ts", "big.ts"],
    ...extra,
  });
  const issue = (key: string, fingerprint: string, repo = "github:acme/chat", checker = "llm") => ({
    id: key,
    key,
    labels: ["deadline-radar", `dr-${fingerprint}`],
    done: false,
    property: { v: 1 as const, fingerprint, repo, checker, file: "a.ts", deadlineDate: null, hash: "h" },
  });

  it("marks nothing gone after a partial scan, for another repo, or for a checker that didn't run", () => {
    const existing = [issue("A-1", "f1"), issue("A-2", "f2", "github:acme/other"), issue("A-3", "f3", "github:acme/chat", "prisma")];
    expect(planSync(scan([], { partial: true }), existing).steps).toEqual([]);
    expect(planSync(scan([]), existing).steps.map((s) => s.kind === "gone" && s.issue.key)).toEqual(["A-1"]);
  });

  it("calls a finding fixed when its checker was skipped because its subject is gone from the files read", () => {
    const gemini = issue("A-4", "f4", "github:acme/chat", "gemini-25");
    expect(planSync(scan([], { notUsed: ["gemini-25"] }), [gemini]).steps.map((s) => s.kind === "gone" && s.issue.key)).toEqual(["A-4"]);
    expect(planSync(scan([], { notUsed: ["gemini-25"], readPaths: [], listedPaths: ["a.ts"] }), [gemini]).steps).toEqual([]);
  });

  it("doesn't call a finding fixed when its file was listed but left out of the read", () => {
    const skipped = { ...issue("A-1", "f1"), property: { ...issue("A-1", "f1").property, file: "big.ts" } };
    const deleted = { ...issue("A-2", "f2"), property: { ...issue("A-2", "f2").property, file: "removed.ts" } };
    expect(planSync(scan([]), [skipped, deleted]).steps.map((s) => s.kind === "gone" && s.issue.key)).toEqual(["A-2"]);
  });

  it("keeps the oldest of two items with one fingerprint and reports the other", () => {
    const plan = planSync(scan([]), [issue("A-1", "f1"), issue("A-7", "f1")]);
    expect(plan.duplicates).toEqual(["A-7"]);
    expect(plan.steps.map((s) => s.kind === "gone" && s.issue.key)).toEqual(["A-1"]);
  });

  it("finds an item by its label when the property is missing", async () => {
    const draft = (await scanOf(SAMPLE_APP)).items[0]!;
    const bare = { id: "1", key: "A-9", labels: ["deadline-radar", `dr-${draft.fingerprint}`], done: false };
    expect(planSync(scan([draft]), [bare]).steps[0]).toMatchObject({ kind: "update", issue: { key: "A-9" }, returned: false });
  });
});
