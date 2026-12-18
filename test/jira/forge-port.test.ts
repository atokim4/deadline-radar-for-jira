import { describe, expect, it } from "vitest";
import { doc } from "../../src/jira/adf";
import { ForgeJiraPort, jiraMessage, type ProductRequester } from "../../src/jira/forge-port";
import { JiraError } from "../../src/jira/port";

interface Sent {
  path: string;
  method: string;
  body?: unknown;
}

/** requestJira as @forge/api would call it, answering from a list of canned responses. */
function requester(answers: { status?: number; body?: unknown }[]) {
  const sent: Sent[] = [];
  const jira: ProductRequester = {
    async requestJira(path, init) {
      sent.push({ path: String(path.value ?? path), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
      const a = answers.shift() ?? { status: 500, body: { errorMessages: ["no canned answer"] } };
      const status = a.status ?? 200;
      return { ok: status < 300, status, text: async () => (a.body === undefined ? "" : JSON.stringify(a.body)) };
    },
  };
  return { jira, sent };
}

const property = { v: 1 as const, fingerprint: "abc", repo: "github:a/b", checker: "llm", file: "api/chat.ts", deadlineDate: "2027-01-14", hash: "h" };

describe("ForgeJiraPort", () => {
  it("searches by label with the property, following nextPageToken", async () => {
    const { jira, sent } = requester([
      { body: { issues: [{ id: "1", key: "S-1", fields: { labels: ["deadline-radar", "dr-abc"], status: { statusCategory: { key: "new" } } }, properties: { "deadline-radar": property } }], nextPageToken: "t2", isLast: false } },
      { body: { issues: [{ id: "2", key: "S-2", fields: { labels: ["deadline-radar"], status: { statusCategory: { key: "done" } } }, properties: { "deadline-radar": { junk: true } } }], isLast: true } },
    ]);
    const found = await new ForgeJiraPort(jira).findRadarIssues("10001", ["10044", "x"]);
    expect(found).toEqual([
      { id: "1", key: "S-1", labels: ["deadline-radar", "dr-abc"], done: false, property },
      { id: "2", key: "S-2", labels: ["deadline-radar"], done: true, property: undefined },
    ]);
    expect(sent[0]).toMatchObject({ path: "/rest/api/3/search/jql", method: "POST", body: { jql: 'project = 10001 AND labels = "deadline-radar" ORDER BY created ASC', properties: ["deadline-radar"], reconcileIssues: [10044] } });
    expect(sent[1]!.body).toMatchObject({ nextPageToken: "t2" });
  });

  it("refuses a non-numeric project id before building JQL", async () => {
    const { jira, sent } = requester([]);
    await expect(new ForgeJiraPort(jira).findRadarIssues("1 OR project = X")).rejects.toThrow(JiraError);
    expect(sent).toEqual([]);
  });

  it("creates an item with its property in the same call, and edits with label adds", async () => {
    const { jira, sent } = requester([{ status: 201, body: { id: "7", key: "S-7" } }, { status: 204 }]);
    const port = new ForgeJiraPort(jira);
    const description = doc({ type: "paragraph", content: [{ type: "text", text: "x" }] });
    expect(await port.createIssue({ projectId: "10001", issueTypeId: "3", summary: "s", description, duedate: "2026-12-31", labels: ["deadline-radar"], property })).toEqual({ id: "7", key: "S-7" });
    await port.editIssue("S-7", { summary: "s2", description, duedate: undefined, addLabels: ["dr-abc"], property });
    expect(sent[0]).toMatchObject({
      path: "/rest/api/3/issue",
      body: { fields: { project: { id: "10001" }, issuetype: { id: "3" }, duedate: "2026-12-31", labels: ["deadline-radar"] }, properties: [{ key: "deadline-radar", value: property }] },
    });
    expect(sent[1]).toMatchObject({ path: "/rest/api/3/issue/S-7", method: "PUT", body: { update: { labels: [{ add: "dr-abc" }] } } });
    expect((sent[1]!.body as { fields: object }).fields).not.toHaveProperty("duedate");
  });

  it("reads the due date field and work types from create metadata", async () => {
    const { jira, sent } = requester([
      { body: { fields: [{ fieldId: "summary" }, { fieldId: "duedate" }] } },
      { body: { issueTypes: [{ id: "1", name: "Task" }, { id: "2", name: "Sub-task", subtask: true }] } },
    ]);
    const port = new ForgeJiraPort(jira);
    expect(await port.canSetDueDate("10001", "1")).toBe(true);
    expect(await port.issueTypes("10001")).toEqual([{ id: "1", name: "Task" }]);
    expect(sent[0]!.path).toBe("/rest/api/3/issue/createmeta/10001/issuetypes/1?maxResults=200");
  });

  it("turns Jira error bodies into short messages", async () => {
    const { jira } = requester([{ status: 400, body: { errors: { duedate: "Field 'duedate' cannot be set." } } }]);
    await expect(new ForgeJiraPort(jira).addComment("S-1", doc())).rejects.toMatchObject({ status: 400, message: "Jira answered 400 (duedate: Field 'duedate' cannot be set.)" });
    expect(jiraMessage(403, "")).toMatch(/lacks permission/);
    expect(jiraMessage(502, "<html>bad gateway</html>")).toBe("Jira answered 502 (<html>bad gateway</html>)");
  });
});
