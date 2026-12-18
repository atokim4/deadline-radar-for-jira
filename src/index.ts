// Forge entry points. Each export is a `handler` in manifest.yml (index.<name>).
// Forge calls a handler with (payload, context), so the ones that take test deps get a one-argument wrapper.
import { createUpgradeItemsAction } from "./forge/actions";
import { pageResolver } from "./forge/resolver";

export { listDeadlinesAction as listDeadlines, scanRepoAction as scanRepo } from "./forge/actions";
export { scanConsumer, weeklyRescan } from "./forge/jobs";

export const createUpgradeItems = (payload: Record<string, unknown>) => createUpgradeItemsAction(payload);
export const pageHandler = pageResolver();
