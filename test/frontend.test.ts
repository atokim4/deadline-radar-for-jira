import { describe, expect, it } from "vitest";
import { daysLabel, daysTone, scanLine, shortTime, syncLine } from "../src/frontend/format";

describe("page formatting", () => {
  it("labels and colours days left", () => {
    expect([-3, -1, 0, 1, 7, 8, 60, 61].map((d) => `${daysLabel({ daysLeft: d })}|${daysTone({ daysLeft: d })}`)).toEqual([
      "in effect 3 days ago|removed",
      "in effect 1 day ago|removed",
      "today|removed",
      "in 1 day|removed",
      "in 7 days|removed",
      "in 8 days|moved",
      "in 60 days|moved",
      "in 61 days|default",
    ]);
    expect(daysLabel({ daysLeft: null })).toBe("no fixed date");
  });

  it("sums up a sync in one line", () => {
    const base = { created: [], createdIds: [], updated: [], unchanged: 0, closedStillFound: [], gone: [], duplicates: [], failed: [], dueDateUnavailable: false };
    expect(syncLine(base)).toBe("Nothing to write.");
    expect(syncLine({ ...base, created: ["S-1", "S-2"], unchanged: 3, gone: ["S-0"], dueDateUnavailable: true })).toBe(
      "2 created, 3 unchanged, 1 item no longer found (commented). The create screen has no due date field, so due dates were left empty.",
    );
  });

  it("formats times in UTC and the scan line", () => {
    expect(shortTime("2026-11-13T09:05:00Z")).toBe("13 Nov, 09:05 UTC");
    expect(shortTime("nope")).toBe("");
    expect(scanLine({ repo: "a/b", state: "done", sync: false, items: [], filesRead: 94, filesListed: 286, commit: "16a677f" })).toBe("read 94 of 286 files at 16a677f");
  });
});
