import { describe, expect, it } from "vitest";
import { describeItem, MAX_DESCRIPTION_JSON } from "../../src/jira/adf";
import { draftItems, type ItemDraft } from "../../src/scan/items";
import { runChecks } from "../../src/scan/registry";
import { adfText } from "../helpers/jira";
import { SAMPLE_APP } from "../helpers/hosts";
import { repoOf } from "../helpers/repo";

const TODAY = "2026-11-13";
const SHA = "b".repeat(40);
const gptItem = (): ItemDraft => {
  const repo = repoOf(SAMPLE_APP, "chat");
  return draftItems(repo.source, runChecks(repo, TODAY), { today: TODAY, bufferDays: 14 }).find((i) => i.deadline.id === "gpt-4o")!;
};

/** Every node in the tree, depth first. */
function nodes(n: unknown, out: Record<string, unknown>[] = []) {
  if (n && typeof n === "object") {
    out.push(n as Record<string, unknown>);
    for (const c of ((n as { content?: unknown[] }).content ?? [])) nodes(c, out);
  }
  return out;
}

describe("describeItem", () => {
  it("writes the date, evidence links, fix steps and the CLI command as valid ADF", () => {
    const item = gptItem();
    const adf = describeItem(item, { today: TODAY, sha: SHA });
    expect(adf).toMatchObject({ version: 1, type: "doc" });
    const all = nodes(adf);
    // ADF rejects empty text nodes and paragraphs directly inside list items are required.
    expect(all.filter((n) => n.type === "text").every((n) => typeof n.text === "string" && (n.text as string).length > 0)).toBe(true);
    expect(all.filter((n) => n.type === "listItem").every((n) => (n.content as { type: string }[])[0]!.type === "paragraph")).toBe(true);

    const text = adfText(adf);
    expect(text).toContain("GPT-4o and GPT-4.1 shut down");
    expect(text).toContain("on 2027-01-14, 62 days from the scan");
    expect(text).toContain("api/chat.ts:4");
    expect(text).toContain(`at commit bbbbbbb`);
    expect(text).toContain(item.fingerprint);

    const links = all.flatMap((n) => ((n.marks as { type: string; attrs?: { href: string } }[] | undefined) ?? []).filter((m) => m.type === "link").map((m) => m.attrs!.href));
    expect(links).toContain(`https://github.com/o/chat/blob/${SHA}/api/chat.ts#L4`);
    expect(links).toContain(item.deadline.sourceUrl);
    const codeBlock = all.find((n) => n.type === "codeBlock")!;
    expect(adfText(codeBlock)).toMatch(/--fix/);
  });

  it("says when the deadline already passed", () => {
    expect(adfText(describeItem(gptItem(), { today: "2027-02-01", sha: SHA }))).toContain("In effect since 2027-01-14, 18 days ago");
  });

  it("stays under Jira's field limit by listing fewer lines and counting the rest", () => {
    const item = gptItem();
    const one = item.evidence[0]!;
    const many = { ...item, evidence: Array.from({ length: 400 }, (_, i) => ({ ...one, line: i + 1, message: `${one.message} ${"x".repeat(900)}`, url: `${one.url}${i}` })) };
    const adf = describeItem(many, { today: TODAY, sha: SHA });
    expect(JSON.stringify(adf).length).toBeLessThanOrEqual(MAX_DESCRIPTION_JSON);
    const text = adfText(adf);
    const shown = (text.match(/api\/chat\.ts:\d+/g) ?? []).length;
    expect(shown).toBeGreaterThan(0);
    expect(text).toContain(`And ${400 - shown} more in the same file`);
  });
});
