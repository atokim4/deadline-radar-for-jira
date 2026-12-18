import { describe, expect, it } from "vitest";
import { scanRepo } from "../../src/scan/service";
import { compactScan, keys, MAX_STORED_BYTES, Store, validateSettings, wholeDays } from "../../src/store/store";
import { FakeKvs } from "../helpers/jira";
import { fakeGitHub, SAMPLE_APP } from "../helpers/hosts";

const NOW = "2026-11-13T12:00:00.000Z";

describe("wholeDays", () => {
  it("takes whole numbers and digit strings, defaults blanks and refuses the rest", () => {
    expect([7, "21", " 30 ", 0, "", "  ", undefined, null].map((v) => wholeDays(v, 14))).toEqual([7, 21, 30, 0, 14, 14, 14, 14]);
    expect([true, [7], "1e1", "7.5", 7.5, -1, 181, "0x10"].map((v) => wholeDays(v, 14))).toEqual(Array(8).fill(undefined));
  });

  it("treats the same repo in another spelling as a duplicate", () => {
    expect(validateSettings("1", "S", { repos: "Acme/Chat\nacme/chat" }, NOW).repos).toEqual(["acme/chat"]);
  });
});

describe("validateSettings", () => {
  it("normalises repo inputs and drops duplicates and blanks", () => {
    const s = validateSettings("10001", "SHOP", { repos: "https://github.com/acme/chat\nacme/chat, \n bitbucket.org/team/api/src/main ", bufferDays: "21", issueTypeId: "10002", autoSync: true }, NOW);
    expect(s).toEqual({ projectId: "10001", projectKey: "SHOP", repos: ["acme/chat", "bitbucket:team/api@main"], bufferDays: 21, issueTypeId: "10002", autoSync: true, updatedAt: NOW });
  });

  it.each([
    [{ repos: ["gitlab.com/a/b"] }, /Only public github.com/],
    [{ repos: Array.from({ length: 11 }, (_, i) => `a/r${i}`) }, /Up to 10/],
    [{ bufferDays: 400 }, /0 to 180/],
    [{ bufferDays: 1.5 }, /whole number/],
    [{ issueTypeId: "10002; DROP" }, /work type/],
    [{ repos: ["acme/chat", "acme/chat@dev"] }, /same repository/],
  ])("rejects %j", (input, message) => {
    expect(() => validateSettings("1", "S", input, NOW)).toThrow(message);
  });

  it("defaults what the form leaves out", () => {
    expect(validateSettings("1", "S", {}, NOW)).toMatchObject({ repos: [], bufferDays: 14, issueTypeId: null, autoSync: false });
  });
});

describe("Store", () => {
  it("lists the projects with repos, one settings key each", async () => {
    const store = new Store(new FakeKvs());
    const s = validateSettings("10001", "SHOP", { repos: ["acme/chat"] }, NOW);
    await store.saveSettings(s);
    await store.saveSettings({ ...s, projectId: "10002", projectKey: "API" });
    expect((await store.configuredProjects()).map((p) => p.projectId).sort()).toEqual(["10001", "10002"]);
    await store.saveSettings({ ...s, repos: [] });
    expect((await store.configuredProjects()).map((p) => p.projectId)).toEqual(["10002"]);
  });

  it("hashes repo names into valid KVS keys", () => {
    expect(keys.scan("10001", "bitbucket:team/api@feature/x+y")).toMatch(/^scan:10001:[0-9a-f]{24}$/);
  });

  it("stores a scan with at most 20 evidence lines per item, and shrinks huge ones under the KVS cap", async () => {
    const scan = await scanRepo("acme/chat", { fetch: fakeGitHub("acme", "chat", SAMPLE_APP).fetch, today: "2026-11-13", bufferDays: 14 });
    const item = scan.items[0]!;
    const huge = { ...scan, items: Array.from({ length: 300 }, (_, n) => ({ ...item, fingerprint: `f${n}`, evidence: Array.from({ length: 60 }, (_, i) => ({ ...item.evidence[0]!, line: i, message: "m".repeat(200) })) })) };
    const compact = compactScan(huge);
    expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThanOrEqual(MAX_STORED_BYTES);
    expect(compact.items.every((i) => i.evidence.length <= 20)).toBe(true);
    expect(compact.items.length).toBeGreaterThan(0);

    const kv = new FakeKvs();
    await new Store(kv).putScan("10001", { repo: "acme/chat", state: "done", trigger: "user", sync: false, queuedAt: NOW, result: huge });
    expect((await new Store(kv).scan("10001", "acme/chat"))?.result?.items.length).toBe(compact.items.length);
  });
});
