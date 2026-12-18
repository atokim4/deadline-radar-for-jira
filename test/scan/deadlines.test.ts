import { describe, expect, it } from "vitest";
import { dueDate, resolveDeadline } from "../../src/scan/deadlines";
import { DEADLINES } from "../../src/scanner/deadlines/data";
import type { CheckerId, CheckerReport, Finding } from "../../src/scanner/lib/types";

const checker = (id: CheckerId): CheckerReport => ({ id, name: id, about: "", repoUrl: "", rulesChecked: 1, findings: [], notes: [] });
const finding = (rule: string, message = "", severity: Finding["severity"] = "error"): Finding => ({
  rule, severity, title: `Title of ${rule}`, message, file: "a.ts", line: 1, why: "", fix: "", sourceUrl: "https://example.test/rule",
});

describe("resolveDeadline", () => {
  it("uses the date the finding names when the table has it", () => {
    const d = resolveDeadline(checker("llm"), finding("shutdown", "gpt-4o shuts down on 2027-01-14."));
    expect(d).toMatchObject({ id: "gpt-4o", date: "2027-01-14" });
  });

  it("keeps a finding's own date when the table doesn't list it", () => {
    const d = resolveDeadline(checker("llm"), finding("retired", "gpt-4-0314 was shut down on 2026-03-26."));
    expect(d).toMatchObject({ id: "llm:retired:2026-03-26", date: "2026-03-26", name: "Title of retired" });
  });

  it("puts the gpt-6-luna request traps on the GPT-4o date", () => {
    expect(resolveDeadline(checker("llm"), finding("tools-effort"))?.id).toBe("gpt-4o");
  });

  it("maps rules of checkers that cover several deadlines", () => {
    expect(resolveDeadline(checker("deno"), finding("val-town"))?.id).toBe("val-town-read-only");
    expect(resolveDeadline(checker("deno"), finding("deno-kv"))?.id).toBe("deno-deploy");
    expect(resolveDeadline(checker("preflight"), finding("grant-leak"))?.id).toBe("supabase-grants");
    expect(resolveDeadline(checker("preflight"), finding("server-adapter-removed"))?.id).toBe("supabase-server-adapters");
  });

  it("falls back to a checker's only deadline", () => {
    expect(resolveDeadline(checker("prisma"), finding("extends-call"))).toMatchObject({ id: "prisma-accelerate", date: "2026-12-01" });
    expect(resolveDeadline(checker("n8n"), finding("removed-node"))).toMatchObject({ id: "n8n-3", date: null });
  });

  it("gives upgrade hazards no date instead of a made-up one", () => {
    expect(resolveDeadline(checker("pg18"), finding("major-bump"))).toMatchObject({ id: "pg18:major-bump", date: null });
    expect(resolveDeadline(checker("llm"), finding("first-block"))).toMatchObject({ date: null });
  });

  it("lets an explicit rule entry win over a date that isn't a deadline", () => {
    const msg = "Sets temperature. Claude Opus 4.7 and later refuse it, and API version 2026-10-21 refuses the field.";
    expect(resolveDeadline(checker("llm"), finding("sampling", msg))).toMatchObject({ id: "llm:sampling", date: null });
  });

  it("dates an end-of-life Postgres major by its own final release", () => {
    const pg14 = "db: postgres:14 runs Postgres 14, whose final community release was 2026-11-12. No more bug or security fixes.";
    const pg13 = "db: postgres:13 runs Postgres 13, whose final community release was 2025-11-13. No more bug or security fixes.";
    expect(resolveDeadline(checker("pg18"), finding("eol-major", pg14, "warning"))?.id).toBe("pg14-eol");
    expect(resolveDeadline(checker("pg18"), finding("eol-major", pg13, "warning"))).toMatchObject({ id: "pg18:eol-major:2025-11-13", date: "2025-11-13" });
  });

  it("leaves notes and informational rules out", () => {
    expect(resolveDeadline(checker("deno"), finding("deno-runtime", "", "warning"))).toBeUndefined();
    expect(resolveDeadline(checker("prisma"), finding("extends-call", "", "note"))).toBeUndefined();
  });

  it("has a deadline for every id the rule map names", () => {
    const ids = new Set(DEADLINES.map((d) => d.id));
    for (const id of ["gpt-4o", "supabase-grants", "supabase-server-adapters", "val-town-read-only", "deno-deploy", "pg14-eol"]) expect(ids.has(id)).toBe(true);
  });
});

describe("dueDate", () => {
  it("subtracts the buffer", () => {
    expect(dueDate({ date: "2027-01-14" }, "2026-11-13", 14)).toBe("2026-12-31");
  });
  it("never lands before today while the deadline is ahead", () => {
    expect(dueDate({ date: "2026-11-30" }, "2026-11-25", 14)).toBe("2026-11-25");
  });
  it("is the deadline itself once it has passed", () => {
    expect(dueDate({ date: "2026-10-28" }, "2026-11-13", 14)).toBe("2026-10-28");
  });
  it("is null without a date, and ignores a negative buffer", () => {
    expect(dueDate({ date: null }, "2026-11-13", 14)).toBeNull();
    expect(dueDate({ date: "2027-01-14" }, "2026-11-13", -5)).toBe("2027-01-14");
  });
});
