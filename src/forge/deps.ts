import { fetch } from "@forge/api";
import { Queue } from "@forge/events";
import { kvs, WhereConditions } from "@forge/kvs";
import { ForgeJiraPort } from "../jira/forge-port";
import type { JobDeps, ScanEventBody } from "../jobs/scan-job";
import { Store, type KeyValueStore } from "../store/store";

/** The queue key in manifest.yml (consumer module). */
export const SCAN_QUEUE = "deadline-radar-scans";

/** @forge/kvs behind the app's small storage interface; `list` follows the query cursor through every page. */
export const forgeKvs: KeyValueStore = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: (key) => kvs.delete(key),
  async list<T>(prefix: string) {
    const out: { key: string; value: T }[] = [];
    let cursor: string | undefined;
    do {
      let q = kvs.query().where("key", WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany<T>();
      out.push(...page.results.map((r) => ({ key: r.key, value: r.value })));
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  },
};

/** Real Forge services for the jobs. Work items are written as the app: the queue and the schedule have no user. */
export function forgeDeps(): JobDeps {
  const queue = new Queue<ScanEventBody>({ key: SCAN_QUEUE });
  return {
    store: new Store(forgeKvs),
    jira: ForgeJiraPort.asApp(),
    fetch,
    queue: { push: (events) => queue.push(events) },
    now: () => new Date(),
  };
}
