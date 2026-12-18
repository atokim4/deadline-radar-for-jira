import { InvocationError, InvocationErrorCode, type AsyncEvent } from "@forge/events";
import { rescanAll, runScanEvent, type ScanEventBody } from "../jobs/scan-job";
import { forgeDeps } from "./deps";

/** Queue consumer: one event per repo scan (see manifest.yml `consumer`). */
export async function scanConsumer(event: AsyncEvent<ScanEventBody>) {
  const outcome = await runScanEvent(forgeDeps(), event.body, event.retryContext?.retryCount ?? 0);
  if (outcome.status === "retry") {
    return new InvocationError({ retryAfter: outcome.afterSeconds, retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED });
  }
  if (outcome.status === "skipped") console.log(`deadline-radar: skipped a scan event (${outcome.reason})`);
}

/** Weekly scheduledTrigger: queues a rescan of every configured repo. */
export async function weeklyRescan() {
  const totals = await rescanAll(forgeDeps());
  console.log(`deadline-radar weekly rescan: ${totals.projects} projects, ${totals.queued} repos queued, ${totals.skipped} skipped, ${totals.failed} projects failed to queue`);
  // Scheduled triggers expect an HTTP-style answer; anything else is logged as an error.
  return { statusCode: 200 };
}
