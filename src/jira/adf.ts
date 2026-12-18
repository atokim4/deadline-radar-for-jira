import { daysBetween } from "../scan/deadlines";
import type { ItemDraft } from "../scan/items";

// Atlassian Document Format: the JSON Jira Cloud's v3 REST API takes for descriptions and comments.
// Only the node types used here are modelled.
type Mark = { type: "link"; attrs: { href: string } } | { type: "code" } | { type: "strong" };
export type AdfInline = { type: "text"; text: string; marks?: Mark[] } | { type: "hardBreak" };
export type AdfBlock =
  | { type: "paragraph"; content: AdfInline[] }
  | { type: "heading"; attrs: { level: number }; content: AdfInline[] }
  | { type: "bulletList"; content: { type: "listItem"; content: AdfBlock[] }[] }
  | { type: "codeBlock"; attrs: { language?: string }; content: { type: "text"; text: string }[] };
export interface AdfDoc {
  version: 1;
  type: "doc";
  content: AdfBlock[];
}

// Empty text nodes are invalid ADF, so every helper drops them.
const text = (t: string, ...marks: Mark[]): AdfInline[] => (t ? [{ type: "text", text: t, ...(marks.length ? { marks } : {}) }] : []);
const link = (t: string, href: string) => text(t, { type: "link", attrs: { href } });
const code = (t: string) => text(t, { type: "code" });
const strong = (t: string) => text(t, { type: "strong" });
const para = (...parts: AdfInline[][]): AdfBlock => ({ type: "paragraph", content: parts.flat() });
const heading = (t: string): AdfBlock => ({ type: "heading", attrs: { level: 3 }, content: text(t) });
const bullets = (items: AdfBlock[][]): AdfBlock => ({ type: "bulletList", content: items.map((content) => ({ type: "listItem", content })) });

export const doc = (...content: AdfBlock[]): AdfDoc => ({ version: 1, type: "doc", content });
export const paragraphDoc = (...parts: AdfInline[][]): AdfDoc => doc(para(...parts));
export { code as adfCode, link as adfLink, text as adfText };

/**
 * Jira's description field holds 32,767 characters, and Cloud counts the stored ADF JSON against it. Staying a
 * little under leaves room for anything Jira adds when it normalises the document.
 */
export const MAX_DESCRIPTION_JSON = 30_000;
/** Evidence lines written into a description before the rest are only counted. */
export const EVIDENCE_IN_DESCRIPTION = 25;
const MAX_SNIPPET = 160;

export interface DescriptionContext {
  today: string;
  /** Commit the scan read, shown in the footer. */
  sha: string;
}

function when(draft: ItemDraft, today: string): AdfInline[] {
  const d = draft.deadline;
  if (!d.date) return text("There is no fixed date: this breaks on the upgrade, whenever you make it.");
  const days = daysBetween(today, d.date);
  const day = `${d.approx ? "around " : "on "}${d.date}`;
  if (days < 0) return [...text("In effect since "), ...strong(d.date), ...text(`, ${-days} days ago. The code below is already affected.`)];
  if (days === 0) return [...text("Takes effect "), ...strong("today"), ...text(".")];
  return [...text("Takes effect "), ...strong(day), ...text(`, ${days} days from the scan.`)];
}

function evidenceList(draft: ItemDraft, limit: number): AdfBlock[] {
  const shown = draft.evidence.slice(0, limit);
  const list = bullets(
    shown.map((e) => {
      const head: AdfInline[] = [...link(`${draft.file}:${e.line}`, e.url), ...text(` ${e.message}`)];
      if (e.approx) head.push(...text(" (text match, worth a look)"));
      const blocks: AdfBlock[] = [para(head)];
      if (e.snippet) {
        const s = e.snippet.trim();
        blocks.push(para(code(s.length > MAX_SNIPPET ? `${s.slice(0, MAX_SNIPPET - 3)}...` : s)));
      }
      return blocks;
    }),
  );
  const more = draft.evidence.length - shown.length;
  return more > 0 ? [list, para(text(`And ${more} more in the same file. A rescan lists them all in the Deadline Radar project page.`))] : [list];
}

function build(draft: ItemDraft, ctx: DescriptionContext, evidenceLimit: number): AdfDoc {
  const blocks: AdfBlock[] = [
    para(strong(draft.deadline.name), text(". "), when(draft, ctx.today), text(" "), link("Vendor notice", draft.deadline.sourceUrl)),
    heading("Where"),
    ...evidenceList(draft, evidenceLimit),
    heading("What to do"),
    bullets(
      draft.steps.map((s) => {
        const blocks = [para(strong(s.title), text(`. ${s.fix}`))];
        if (s.why) blocks.push(para(text(s.why), text(" "), link("Source", s.sourceUrl)));
        return blocks;
      }),
    ),
  ];
  if (draft.cli) {
    blocks.push(heading(draft.cli.label || "Check it locally"), { type: "codeBlock", attrs: { language: "shell" }, content: [{ type: "text", text: draft.cli.command }] });
  }
  blocks.push(
    para(
      text(`Found by Deadline Radar in ${draft.repo} at commit `),
      code(ctx.sha.slice(0, 7)),
      text(`. Rescans update this item while the code still has it. Fingerprint `),
      code(draft.fingerprint),
      text("."),
    ),
  );
  return doc(...blocks);
}

/** The description of a work item, cut down to fit Jira's field limit by listing fewer evidence lines. */
export function describeItem(draft: ItemDraft, ctx: DescriptionContext): AdfDoc {
  let limit = Math.min(EVIDENCE_IN_DESCRIPTION, draft.evidence.length);
  for (;;) {
    const adf = build(draft, ctx, limit);
    if (JSON.stringify(adf).length <= MAX_DESCRIPTION_JSON || limit <= 1) return adf;
    limit = Math.max(1, Math.floor(limit / 2));
  }
}
