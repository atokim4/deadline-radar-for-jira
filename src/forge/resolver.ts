import Resolver from "@forge/resolver";
import { RepoError } from "../repos/errors";
import { ForgeJiraPort } from "../jira/forge-port";
import { JiraError } from "../jira/port";
import { enqueueScans, type JobDeps } from "../jobs/scan-job";
import { validateSettings } from "../store/store";
import { accessOf, demand, type Access } from "./access";
import { forgeDeps } from "./deps";
import { pageView, type PageView } from "./page";

/** What every resolver answers: the data, or an error the page can show as is. */
export type Answer<T> = { ok: true; data: T } | { ok: false; error: { kind: string; message: string } };

export interface PageData {
  project: { id: string; key: string };
  access: Access;
  issueTypes: { id: string; name: string }[];
  /** Set when Jira didn't answer for the work types: the page still loads, the settings form says why the list is empty. */
  issueTypesError?: string;
  view: PageView;
}

interface ProjectContext {
  id: string;
  key: string;
}

/** The project comes from the page's own context, never from the payload: a user can't point the app elsewhere. */
function projectOf(context: Record<string, unknown>): ProjectContext {
  const project = (context.extension as { project?: { id?: unknown; key?: unknown } } | undefined)?.project;
  const id = typeof project?.id === "number" ? String(project.id) : project?.id;
  if (typeof id !== "string" || !/^\d+$/.test(id) || typeof project?.key !== "string") {
    throw new RepoError("input", "Open Deadline Radar from a Jira project page.");
  }
  return { id, key: project.key };
}

async function answer<T>(run: () => Promise<T>): Promise<Answer<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    if (err instanceof RepoError) return { ok: false, error: { kind: err.kind, message: err.message } };
    if (err instanceof JiraError) return { ok: false, error: { kind: "jira", message: err.message } };
    console.error("deadline-radar resolver failed", err);
    return { ok: false, error: { kind: "internal", message: "Something failed inside the app. Reload the page; the app log has the details." } };
  }
}

export interface ResolverDeps {
  jobs: () => JobDeps;
  userJira: () => Pick<ForgeJiraPort, "myPermissions" | "issueTypes">;
  now: () => Date;
}

const defaults: ResolverDeps = { jobs: forgeDeps, userJira: ForgeJiraPort.asUser, now: () => new Date() };

/** The project page's backend: load, save settings, queue scans. Exported for tests with fake deps. */
export function handlers(deps: ResolverDeps = defaults) {
  async function load(project: ProjectContext, access: Access): Promise<PageData> {
    const jobs = deps.jobs();
    const settings = await jobs.store.settings(project.id);
    const scans = await jobs.store.scans(project.id, settings?.repos ?? []);
    const view = pageView(settings, scans, deps.now());
    if (!access.admin) return { project, access, issueTypes: [], view };
    try {
      return { project, access, issueTypes: await deps.userJira().issueTypes(project.id), view };
    } catch (err) {
      console.error("deadline-radar: work types failed to load", err);
      return { project, access, issueTypes: [], issueTypesError: "Jira didn't send this project's work types. Reload the page to try again.", view };
    }
  }

  return {
    getPage: (context: Record<string, unknown>) =>
      answer(async () => {
        const project = projectOf(context);
        const access = await accessOf(deps.userJira(), project.id);
        demand(access, "browse");
        return load(project, access);
      }),

    /** Lighter than getPage: what the page polls while a scan runs. */
    getView: (context: Record<string, unknown>) =>
      answer(async () => {
        const project = projectOf(context);
        demand(await accessOf(deps.userJira(), project.id), "browse");
        const store = deps.jobs().store;
        const settings = await store.settings(project.id);
        return pageView(settings, await store.scans(project.id, settings?.repos ?? []), deps.now());
      }),

    saveSettings: (context: Record<string, unknown>, payload: unknown) =>
      answer(async () => {
        const project = projectOf(context);
        const access = await accessOf(deps.userJira(), project.id);
        demand(access, "admin");
        const jobs = deps.jobs();
        const next = validateSettings(project.id, project.key, payload, new Date().toISOString());
        if (next.issueTypeId) {
          const types = await deps.userJira().issueTypes(project.id);
          if (!types.some((t) => t.id === next.issueTypeId)) throw new RepoError("input", "That work type isn't available in this project.");
        }
        const before = await jobs.store.settings(project.id);
        await jobs.store.saveSettings(next);
        for (const removed of (before?.repos ?? []).filter((r) => !next.repos.includes(r))) await jobs.store.forgetScan(project.id, removed);
        return load(project, access);
      }),

    /** Queues a scan of every configured repo; with `sync`, the scan also creates and updates work items. */
    scan: (context: Record<string, unknown>, payload: unknown) =>
      answer(async () => {
        const project = projectOf(context);
        const sync = (payload as { sync?: unknown } | undefined)?.sync === true;
        const access = await accessOf(deps.userJira(), project.id);
        demand(access, sync ? "create" : "browse");
        const jobs = deps.jobs();
        const settings = await jobs.store.settings(project.id);
        if (!settings?.repos.length) throw new RepoError("input", "Add a repository in the settings first.");
        if (sync && !settings.issueTypeId) throw new RepoError("input", "A project admin has to pick a work type in the settings before work items can be created.");
        return enqueueScans(jobs, settings, settings.repos, { sync, trigger: "user" });
      }),
  };
}

/** The `resolver` function of the project page in manifest.yml. */
export function pageResolver() {
  const h = handlers();
  return new Resolver()
    .define("getPage", ({ context }) => h.getPage(context))
    .define("getView", ({ context }) => h.getView(context))
    .define("saveSettings", ({ context, payload }) => h.saveSettings(context, payload))
    .define("scan", ({ context, payload }) => h.scan(context, payload))
    .getDefinitions();
}
