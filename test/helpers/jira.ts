import type { AdfDoc } from "../../src/jira/adf";
import { JiraError, type IssueEdit, type JiraPort, type NewIssue, type RadarIssue, type RadarProperty } from "../../src/jira/port";
import type { KeyValueStore } from "../../src/store/store";

export interface FakeIssue {
  id: string;
  key: string;
  summary: string;
  description: AdfDoc;
  duedate?: string | null;
  labels: string[];
  done: boolean;
  property?: RadarProperty;
  comments: AdfDoc[];
}

/** An in-memory Jira project that records every write, so tests can assert "nothing was written". */
export class FakeJira implements JiraPort {
  issues: FakeIssue[] = [];
  writes: string[] = [];
  dueDateOnScreen = true;
  /** The edit screen lacks the due date field: edits that set it fail like Jira's 400. */
  dueDateOnEditScreen = true;
  /** Ids the search index hasn't caught up with: only found when passed as reconcile ids. */
  unindexed = new Set<string>();
  /** Throws this on the next create or edit whose summary matches. */
  failOn?: { match: RegExp; error: JiraError };
  private next = 1;

  constructor(readonly projectKey = "SHOP") {}

  async findRadarIssues(_projectId: string, reconcileIds: readonly string[] = []): Promise<RadarIssue[]> {
    return this.issues
      .filter((i) => i.labels.includes("deadline-radar") && (!this.unindexed.has(i.id) || reconcileIds.includes(i.id)))
      .map((i) => ({ id: i.id, key: i.key, labels: [...i.labels], done: i.done, property: i.property && structuredClone(i.property) }));
  }

  async canSetDueDate() {
    return this.dueDateOnScreen;
  }

  private maybeFail(summary: string) {
    if (this.failOn && this.failOn.match.test(summary)) throw this.failOn.error;
  }

  async createIssue(issue: NewIssue) {
    this.maybeFail(issue.summary);
    const n = this.next++;
    const made: FakeIssue = {
      id: String(10_000 + n),
      key: `${this.projectKey}-${n}`,
      summary: issue.summary,
      description: issue.description,
      duedate: issue.duedate,
      labels: [...issue.labels],
      done: false,
      property: structuredClone(issue.property),
      comments: [],
    };
    this.issues.push(made);
    this.writes.push(`create ${made.key}`);
    return { id: made.id, key: made.key };
  }

  private get(key: string) {
    const issue = this.issues.find((i) => i.key === key);
    if (!issue) throw new JiraError(404, `no ${key}`);
    return issue;
  }

  async editIssue(key: string, edit: IssueEdit) {
    this.maybeFail(edit.summary);
    const issue = this.get(key);
    if (edit.duedate !== undefined && !this.dueDateOnEditScreen) throw new JiraError(400, "Jira answered 400 (duedate: Field 'duedate' cannot be set.)");
    Object.assign(issue, { summary: edit.summary, description: edit.description, property: structuredClone(edit.property) });
    if (edit.duedate !== undefined) issue.duedate = edit.duedate;
    issue.labels.push(...edit.addLabels);
    this.writes.push(`edit ${key}`);
  }

  async setProperty(key: string, property: RadarProperty) {
    this.get(key).property = structuredClone(property);
    this.writes.push(`property ${key}`);
  }

  async addComment(key: string, body: AdfDoc) {
    this.get(key).comments.push(body);
    this.writes.push(`comment ${key}`);
  }
}

/** A Map-backed KVS that clones on the way in and out, like a real store. */
export class FakeKvs implements KeyValueStore {
  data = new Map<string, unknown>();
  async get<T>(key: string) {
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async set<T>(key: string, value: T) {
    if (!/^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/.test(key) || key.length > 500) throw new Error(`invalid KVS key ${key}`);
    const size = Buffer.byteLength(JSON.stringify(value));
    if (size > 240 * 1024) throw new Error(`KVS value too big: ${size}`);
    this.data.set(key, structuredClone(JSON.parse(JSON.stringify(value)) as T));
  }
  async delete(key: string) {
    this.data.delete(key);
  }
  async list<T>(prefix: string) {
    return [...this.data.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) as T }));
  }
}

/** Plain text of an ADF document, for assertions. */
export function adfText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === "text") return n.text ?? "";
  const inner = (n.content ?? []).map(adfText).join(n.type === "doc" || n.type === "bulletList" ? "\n" : "");
  return n.type === "paragraph" || n.type === "heading" ? `${inner}\n` : inner;
}
