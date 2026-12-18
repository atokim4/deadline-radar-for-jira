import { asApp, asUser, route } from "@forge/api";
import { JiraError, PROPERTY_KEY, RADAR_LABEL, type IssueEdit, type JiraPort, type NewIssue, type RadarIssue, type RadarProperty } from "./port";

/** The part of @forge/api's product fetch the port uses; asApp() and asUser() both provide it. */
export interface ProductRequester {
  requestJira(path: ReturnType<typeof route>, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{
    ok: boolean;
    status: number;
    text(): Promise<string>;
  }>;
}

const JSON_HEADERS = { Accept: "application/json", "Content-Type": "application/json" };
/** Search pages: 100 is the most /search/jql returns per page when properties are asked for. */
const PAGE = 100;
/** A project with more Deadline Radar items than this is not one the sync was made for; stop instead of looping. */
const MAX_PAGES = 20;

async function call<T>(jira: ProductRequester, path: ReturnType<typeof route>, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await jira.requestJira(path, { method: init?.method ?? "GET", headers: JSON_HEADERS, body: init?.body === undefined ? undefined : JSON.stringify(init.body) });
  const raw = await res.text();
  if (!res.ok) throw new JiraError(res.status, jiraMessage(res.status, raw));
  return (raw ? JSON.parse(raw) : undefined) as T;
}

/** Jira's error bodies list messages and per-field errors; keep them short enough to show in the UI. */
export function jiraMessage(status: number, raw: string): string {
  let detail = "";
  try {
    const body = JSON.parse(raw) as { errorMessages?: string[]; errors?: Record<string, string> };
    detail = [...(body.errorMessages ?? []), ...Object.entries(body.errors ?? {}).map(([field, msg]) => `${field}: ${msg}`)].join("; ");
  } catch {
    detail = raw.slice(0, 200);
  }
  const head =
    status === 401 || status === 403
      ? "Jira refused the request: the app or user lacks permission in this project"
      : status === 404
        ? "Jira couldn't find the project or work item"
        : status === 429
          ? "Jira is rate limiting the app; try again in a few minutes"
          : `Jira answered ${status}`;
  return detail ? `${head} (${detail.slice(0, 300)})` : head;
}

interface SearchPage {
  issues?: { id: string; key: string; fields?: { labels?: string[]; status?: { statusCategory?: { key?: string } } }; properties?: Record<string, unknown> }[];
  nextPageToken?: string;
  isLast?: boolean;
}

const isProperty = (v: unknown): v is RadarProperty =>
  typeof v === "object" && v !== null && (v as RadarProperty).v === 1 && typeof (v as RadarProperty).fingerprint === "string" && typeof (v as RadarProperty).repo === "string" &&
  typeof (v as RadarProperty).file === "string";

export class ForgeJiraPort implements JiraPort {
  constructor(private readonly jira: ProductRequester) {}

  /** The app's own identity: used by the queue consumer and the weekly rescan, where no user is present. */
  static asApp = () => new ForgeJiraPort(asApp());
  static asUser = () => new ForgeJiraPort(asUser());

  async findRadarIssues(projectId: string, reconcileIds: readonly string[] = []): Promise<RadarIssue[]> {
    if (!/^\d+$/.test(projectId)) throw new JiraError(400, "Project id must be numeric.");
    const found: RadarIssue[] = [];
    let token: string | undefined;
    // Jira accepts up to 50 ids to read its own recent writes; the newest matter most.
    const reconcile = reconcileIds.filter((id) => /^\d+$/.test(id)).slice(-50).map(Number);
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = {
        jql: `project = ${projectId} AND labels = "${RADAR_LABEL}" ORDER BY created ASC`,
        fields: ["labels", "status"],
        properties: [PROPERTY_KEY],
        maxResults: PAGE,
        ...(reconcile.length ? { reconcileIssues: reconcile } : {}),
        ...(token ? { nextPageToken: token } : {}),
      };
      const res = await call<SearchPage>(this.jira, route`/rest/api/3/search/jql`, { method: "POST", body });
      for (const issue of res.issues ?? []) {
        const property = issue.properties?.[PROPERTY_KEY];
        found.push({
          id: issue.id,
          key: issue.key,
          labels: issue.fields?.labels ?? [],
          done: issue.fields?.status?.statusCategory?.key === "done",
          property: isProperty(property) ? property : undefined,
        });
      }
      if (res.isLast !== false || !res.nextPageToken) return found;
      token = res.nextPageToken;
    }
    throw new JiraError(413, `This project has more than ${PAGE * MAX_PAGES} Deadline Radar work items; the sync stopped instead of reading them all.`);
  }

  async canSetDueDate(projectId: string, issueTypeId: string): Promise<boolean> {
    const res = await call<{ fields?: { fieldId: string }[]; results?: { fieldId: string }[] }>(
      this.jira,
      route`/rest/api/3/issue/createmeta/${projectId}/issuetypes/${issueTypeId}?maxResults=200`,
    );
    return (res.fields ?? res.results ?? []).some((f) => f.fieldId === "duedate");
  }

  async createIssue(issue: NewIssue): Promise<{ id: string; key: string }> {
    const fields: Record<string, unknown> = {
      project: { id: issue.projectId },
      issuetype: { id: issue.issueTypeId },
      summary: issue.summary,
      description: issue.description,
      labels: issue.labels,
    };
    if (issue.duedate !== undefined) fields.duedate = issue.duedate;
    return call(this.jira, route`/rest/api/3/issue`, { method: "POST", body: { fields, properties: [{ key: PROPERTY_KEY, value: issue.property }] } });
  }

  async editIssue(key: string, edit: IssueEdit): Promise<void> {
    const fields: Record<string, unknown> = { summary: edit.summary, description: edit.description };
    if (edit.duedate !== undefined) fields.duedate = edit.duedate;
    const body = {
      fields,
      ...(edit.addLabels.length ? { update: { labels: edit.addLabels.map((add) => ({ add })) } } : {}),
      properties: [{ key: PROPERTY_KEY, value: edit.property }],
    };
    await call(this.jira, route`/rest/api/3/issue/${key}`, { method: "PUT", body });
  }

  async setProperty(key: string, property: RadarProperty): Promise<void> {
    await call(this.jira, route`/rest/api/3/issue/${key}/properties/${PROPERTY_KEY}`, { method: "PUT", body: property });
  }

  async addComment(key: string, body: unknown): Promise<void> {
    await call(this.jira, route`/rest/api/3/issue/${key}/comment`, { method: "POST", body: { body } });
  }

  /** Work types a user can pick for new items: standard ones (no sub-tasks), in the project's own order. */
  async issueTypes(projectId: string): Promise<{ id: string; name: string }[]> {
    const res = await call<{ issueTypes?: { id: string; name: string; subtask?: boolean }[]; createMetaIssueType?: { id: string; name: string; subtask?: boolean }[] }>(
      this.jira,
      route`/rest/api/3/issue/createmeta/${projectId}/issuetypes?maxResults=200`,
    );
    return (res.issueTypes ?? res.createMetaIssueType ?? []).filter((t) => !t.subtask).map(({ id, name }) => ({ id, name }));
  }

  /** A project's numeric id from its key, as the caller sees it (404 when they can't browse it). */
  async projectByKey(key: string): Promise<{ id: string; key: string; name: string }> {
    if (!/^[A-Z][A-Z0-9_]{0,254}$/.test(key)) throw new JiraError(400, `"${key}" isn't a Jira project key.`);
    const res = await call<{ id: string; key: string; name: string }>(this.jira, route`/rest/api/3/project/${key}`);
    return { id: String(res.id), key: res.key, name: res.name };
  }

  /** Whether the signed-in user holds each permission in the project (asUser only). */
  async myPermissions(projectId: string, keys: readonly string[]): Promise<Record<string, boolean>> {
    const res = await call<{ permissions?: Record<string, { havePermission?: boolean }> }>(
      this.jira,
      route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=${keys.join(",")}`,
    );
    return Object.fromEntries(keys.map((k) => [k, res.permissions?.[k]?.havePermission === true]));
  }
}
