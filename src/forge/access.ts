import { RepoError } from "../repos/errors";
import type { ForgeJiraPort } from "../jira/forge-port";

export type Need = "browse" | "create" | "admin";

const KEYS = ["BROWSE_PROJECTS", "CREATE_ISSUES", "ADMINISTER_PROJECTS", "ADMINISTER"] as const;

export interface Access {
  browse: boolean;
  create: boolean;
  /** Project admin or Jira admin: may change the repo list and settings. */
  admin: boolean;
}

/**
 * What the signed-in user may do in the project, from Jira's own permission check. The app writes work items as
 * itself, so this is what stops a user without "Create work items" from creating them through the app.
 */
export async function accessOf(userJira: Pick<ForgeJiraPort, "myPermissions">, projectId: string): Promise<Access> {
  const p = await userJira.myPermissions(projectId, KEYS);
  return { browse: p.BROWSE_PROJECTS === true, create: p.CREATE_ISSUES === true, admin: p.ADMINISTER_PROJECTS === true || p.ADMINISTER === true };
}

const MESSAGES: Record<Need, string> = {
  browse: "You need permission to browse this project.",
  create: "You need the Create work items permission in this project.",
  admin: "Only project admins can change Deadline Radar's settings.",
};

export function demand(access: Access, need: Need): void {
  if (!access[need]) throw new RepoError("forbidden", MESSAGES[need]);
}
