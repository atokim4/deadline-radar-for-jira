import type { AdfDoc } from "./adf";

/** The issue property each Deadline Radar work item carries: who it belongs to and what was last written. */
export interface RadarProperty {
  v: 1;
  fingerprint: string;
  repo: string;
  checker: string;
  /** The file the item is about: it can only be called fixed when a scan actually read this file. */
  file: string;
  /** The vendor date the due date was set from; the due date is only rewritten when this date changes. */
  deadlineDate: string | null;
  /** Hash of the content last written, so a rescan only edits an item when its finding changed. */
  hash: string;
  /** Commit at which the finding was no longer in the code; cleared when it comes back. */
  goneAt?: string;
}

export const PROPERTY_KEY = "deadline-radar";
export const RADAR_LABEL = "deadline-radar";
/** Jira labels can't hold spaces; this one carries the fingerprint, so JQL finds an item even without its property. */
export const fingerprintLabel = (fingerprint: string) => `dr-${fingerprint}`;

/** A work item Deadline Radar made earlier, as the search returns it. */
export interface RadarIssue {
  id: string;
  key: string;
  labels: string[];
  /** The status category is "done": the team closed it. */
  done: boolean;
  property?: RadarProperty;
}

export interface NewIssue {
  projectId: string;
  issueTypeId: string;
  summary: string;
  description: AdfDoc;
  /** Left out when the project's create screen has no due date field. */
  duedate?: string | null;
  labels: string[];
  property: RadarProperty;
}

export interface IssueEdit {
  summary: string;
  description: AdfDoc;
  /** Left out to keep the due date the team set; only sent when the vendor date moved. */
  duedate?: string | null;
  /** Labels to add; existing labels stay. */
  addLabels: string[];
  property: RadarProperty;
}

/**
 * The Jira calls the sync needs. The Forge implementation is in jira/forge-port.ts; tests use an in-memory Jira.
 * Every method throws JiraError on a failed call.
 */
export interface JiraPort {
  /**
   * Every work item in the project with the deadline-radar label. `reconcileIds` are items created moments ago:
   * Jira's search is eventually consistent and may not list them yet without this hint.
   */
  findRadarIssues(projectId: string, reconcileIds?: readonly string[]): Promise<RadarIssue[]>;
  /** Whether the project's create screen for this type has the due date field. */
  canSetDueDate(projectId: string, issueTypeId: string): Promise<boolean>;
  createIssue(issue: NewIssue): Promise<{ id: string; key: string }>;
  editIssue(key: string, edit: IssueEdit): Promise<void>;
  setProperty(key: string, property: RadarProperty): Promise<void>;
  addComment(key: string, body: AdfDoc): Promise<void>;
}

export class JiraError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "JiraError";
  }
}
