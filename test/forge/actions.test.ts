import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeGitHub, SAMPLE_APP } from "../helpers/hosts";

// The Forge runtime's egress-checked fetch, replaced by a fake GitHub per test.
const forgeFetch = vi.hoisted(() => vi.fn());
vi.mock("@forge/api", () => ({ fetch: forgeFetch, default: { fetch: forgeFetch } }));

const { listDeadlines, scanRepo } = await import("../../src/index");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  forgeFetch.mockReset();
});

describe("scan-repo action", () => {
  it("scans a public GitHub repo through @forge/api fetch and answers with dated items", async () => {
    forgeFetch.mockImplementation(fakeGitHub("acme", "chat", SAMPLE_APP).fetch);
    const answer = await scanRepo({ repo: "https://github.com/acme/chat", bufferDays: 30 });
    if ("error" in answer) throw new Error(answer.error.message);
    expect(answer.repo).toBe("acme/chat");
    expect(answer.today).toBe("2026-11-13");
    const gpt = answer.items.find((i) => i.deadline === "GPT-4o and GPT-4.1 shut down")!;
    expect(gpt).toMatchObject({ file: "api/chat.ts", deadlineDate: "2027-01-14", daysLeft: 62, due: "2026-12-15" });
    expect(gpt.evidence[0]!.url).toContain("github.com/acme/chat/blob/");
    expect(answer.items.some((i) => i.deadline === "Prisma Accelerate shuts down")).toBe(true);
    expect(forgeFetch.mock.calls.every(([url]) => /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(url))).toBe(true);
  });

  it("runs only the checkers asked for", async () => {
    forgeFetch.mockImplementation(fakeGitHub("acme", "chat", SAMPLE_APP).fetch);
    const answer = await scanRepo({ repo: "acme/chat", checkers: "prisma" });
    if ("error" in answer) throw new Error(answer.error.message);
    expect(answer.checkersRun).toEqual(["Prisma Accelerate shutdown: 3"]);
  });

  it.each([
    [{}, "input", /Name a repository/],
    [{ repo: "acme/chat", bufferDays: -1 }, "input", /bufferDays/],
    [{ repo: "acme/chat", bufferDays: "two" }, "input", /bufferDays/],
    [{ repo: "acme/chat", checkers: "llm,bogus" }, "input", /Unknown checker bogus/],
  ])("validates model-supplied input %j before fetching", async (payload, kind, message) => {
    const answer = await scanRepo(payload);
    expect(answer).toEqual({ error: { kind, message: expect.stringMatching(message) } });
    expect(forgeFetch).not.toHaveBeenCalled();
  });

  it("returns host errors as data the agent can relay", async () => {
    forgeFetch.mockImplementation(fakeGitHub("acme", "chat", {}, { rateLimited: true }).fetch);
    expect(await scanRepo({ repo: "acme/chat" })).toEqual({ error: { kind: "rate-limited", message: expect.stringMatching(/until 08:00 UTC/) } });
  });

  it("hides internal errors behind a generic message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    forgeFetch.mockImplementation(async () => ({ ok: true, status: 200, headers: { get: () => null, has: () => false }, text: async () => { throw new Error("boom"); }, json: async () => ({}) }));
    expect(await scanRepo({ repo: "acme/chat" })).toEqual({ error: { kind: "internal", message: expect.stringMatching(/failed inside the app/) } });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("list-deadlines action", () => {
  it("lists every deadline with days left and what is already in effect", () => {
    const answer = listDeadlines({});
    if ("error" in answer) throw new Error(answer.error.message);
    const gpt = answer.deadlines.find((d) => d.id === "gpt-4o")!;
    expect(gpt).toMatchObject({ date: "2027-01-14", daysLeft: 62, inEffect: false });
    expect(answer.deadlines.find((d) => d.id === "node26-lts")).toMatchObject({ inEffect: true });
    expect(answer.deadlines.find((d) => d.id === "n8n-3")).toMatchObject({ date: null, daysLeft: null });
  });

  it("filters to a day and rejects a bad one", () => {
    const answer = listDeadlines({ before: "2026-12-31" });
    if ("error" in answer) throw new Error(answer.error.message);
    expect(answer.deadlines.every((d) => d.date !== null && d.date <= "2026-12-31")).toBe(true);
    expect(listDeadlines({ before: "next March" })).toEqual({ error: { kind: "input", message: expect.stringMatching(/2027-03-01/) } });
  });
});
