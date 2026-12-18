import { describe, expect, it } from "vitest";
import { draftItems, fingerprintOf, summaryOf } from "../../src/scan/items";
import { runChecks } from "../../src/scan/registry";
import { SAMPLE_APP } from "../helpers/hosts";
import { repoOf } from "../helpers/repo";

const TODAY = "2026-11-13";
const draft = (files: Record<string, string>) => {
  const repo = repoOf(files, "chat");
  return draftItems(repo.source, runChecks(repo, TODAY), { today: TODAY, bufferDays: 14 });
};

describe("draftItems", () => {
  it("makes one item per deadline and file, nearest due first", () => {
    const items = draft(SAMPLE_APP);
    const keys = items.map((i) => `${i.deadline.id} ${i.file}`);
    expect(keys).toContain("gpt-4o api/chat.ts");
    expect(keys).toContain("prisma-accelerate lib/db.ts");
    expect(keys.indexOf("prisma-accelerate lib/db.ts")).toBeLessThan(keys.indexOf("gpt-4o api/chat.ts"));

    const gpt = items.find((i) => i.deadline.id === "gpt-4o" && i.file === "api/chat.ts")!;
    expect(gpt.due).toBe("2026-12-31");
    expect(gpt.severity).toBe("error");
    expect(gpt.summary).toBe("GPT-4o and GPT-4.1 shut down 2027-01-14: 2 lines in api/chat.ts");
    expect(gpt.evidence.map((e) => e.line)).toEqual(expect.arrayContaining([4, 7]));
    expect(gpt.evidence[0]!.url).toBe(`https://github.com/o/chat/blob/${"b".repeat(40)}/api/chat.ts#L4`);
    expect(gpt.steps.map((s) => s.rule)).toEqual(expect.arrayContaining(["shutdown", "tools-effort"]));
    expect(gpt.cli?.command).toMatch(/--fix/);
  });

  it("keeps the fingerprint when lines move, and changes it per file and deadline", () => {
    const before = draft(SAMPLE_APP).find((i) => i.deadline.id === "gpt-4o")!;
    const shifted = { ...SAMPLE_APP, "api/chat.ts": `// header\n\n${SAMPLE_APP["api/chat.ts"]}` };
    const after = draft(shifted).find((i) => i.deadline.id === "gpt-4o")!;
    expect(after.evidence[0]!.line).toBe(before.evidence[0]!.line + 2);
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(fingerprintOf("github:o/chat", "gpt-4o", "api/other.ts")).not.toBe(before.fingerprint);
    expect(fingerprintOf("github:o/chat", "prisma-accelerate", "api/chat.ts")).not.toBe(before.fingerprint);
    expect(before.fingerprint).toMatch(/^[0-9a-f]{20}$/);
  });

  it("returns nothing for a clean repo", () => {
    expect(draft({ "src/index.ts": "export const x = 1;\n", "package.json": '{"name":"x"}' })).toEqual([]);
  });
});

describe("summaryOf", () => {
  const d = { id: "x", name: "Thing ends", date: "2027-01-14", approx: false, sourceUrl: "" };
  it("says when a deadline is past, approximate or undated", () => {
    expect(summaryOf(d, 1, "a.ts", "2027-02-01")).toBe("Thing ends (in effect since 2027-01-14): 1 line in a.ts");
    expect(summaryOf({ ...d, approx: true }, 3, "a.ts", TODAY)).toBe("Thing ends about 2027-01-14: 3 lines in a.ts");
    expect(summaryOf({ ...d, date: null }, 2, "a.ts", TODAY)).toBe("Thing ends (no fixed date): 2 lines in a.ts");
  });
  it("fits Jira's 255-character summary by cutting the path from the left", () => {
    const s = summaryOf(d, 1, `${"deep/".repeat(80)}file.ts`, TODAY);
    expect(s.length).toBe(255);
    expect(s.endsWith("/file.ts")).toBe(true);
  });
});
