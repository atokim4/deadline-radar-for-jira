import type { Rule } from "../types";
import {
  authUsersExposed,
  definerFunctionAnon,
  definerSearchPath,
  rlsDisabled,
  rlsNoPolicy,
  rlsPermissivePolicy,
  rlsUpdatePrivilegedColumn,
  storagePublicBucket,
  viewBypassesRls,
} from "./database";
import { grantBroad, grantLeak, grantsMissing } from "./grants";
import { envFileCommitted, publicEnvSecret, serverSecretInClient } from "./secrets";
import { webhookParsedBody, webhookUnverified } from "./stripe";
import { serverAdapterRemoved } from "./server-adapters";
import { cronJobDirectWrite } from "./cron";

export const allRules: Rule[] = [
  rlsDisabled,
  rlsPermissivePolicy,
  rlsNoPolicy,
  rlsUpdatePrivilegedColumn,
  viewBypassesRls,
  authUsersExposed,
  definerSearchPath,
  definerFunctionAnon,
  storagePublicBucket,
  grantLeak,
  grantsMissing,
  grantBroad,
  serverSecretInClient,
  publicEnvSecret,
  webhookUnverified,
  webhookParsedBody,
  envFileCommitted,
  serverAdapterRemoved,
  cronJobDirectWrite,
];

/** Named sets of checks for `--only`, so a focused skill can run just its part. */
export const ruleGroups: Record<string, string[]> = {
  database: [rlsDisabled, rlsPermissivePolicy, rlsNoPolicy, rlsUpdatePrivilegedColumn, viewBypassesRls, authUsersExposed, definerSearchPath, definerFunctionAnon, storagePublicBucket, grantLeak, grantsMissing, grantBroad].map((r) => r.id),
  secrets: [serverSecretInClient, publicEnvSecret, envFileCommitted].map((r) => r.id),
  stripe: [webhookUnverified, webhookParsedBody].map((r) => r.id),
  /** Supabase breaking changes that make code or migrations fail after an upgrade or a cutoff date. */
  breaking: [serverAdapterRemoved, cronJobDirectWrite].map((r) => r.id),
};
