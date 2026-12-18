import { invoke } from "@forge/bridge";
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  xcss,
} from "@forge/react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { PageView, RepoView, TimelineRow } from "../forge/page";
import type { Answer, PageData } from "../forge/resolver";
import type { EnqueueResult } from "../jobs/scan-job";
import { daysLabel, daysTone, scanLine, shortTime, STATE_LABEL, syncLine } from "./format";
import { SettingsForm, type SettingsInput } from "./settings";

/** How often the page asks for news while a scan is queued or running. */
const POLL_MS = 4000;

type Problem = { kind: string; message: string };

async function call<T>(key: string, payload?: Record<string, unknown>): Promise<{ data?: T; error?: Problem }> {
  try {
    // Without metadata options, invoke resolves to the resolver's own return value.
    const res = (await invoke(key, payload)) as Answer<T>;
    return res.ok ? { data: res.data } : { error: res.error };
  } catch {
    return { error: { kind: "network", message: "Couldn't reach the app. Check your connection and reload the page." } };
  }
}

const card = xcss({ padding: "space.200", borderColor: "color.border", borderWidth: "border.width", borderStyle: "solid", borderRadius: "radius.medium" });

function Timeline({ rows }: { rows: TimelineRow[] }) {
  return (
    <DynamicTable
      caption="Deadlines found in this project's repositories"
      head={{
        cells: [
          { key: "deadline", content: "Deadline" },
          { key: "date", content: "Date" },
          { key: "left", content: "When" },
          { key: "items", content: "Work items" },
          { key: "repos", content: "Repositories" },
        ],
      }}
      rows={rows.map((r) => ({
        key: r.id,
        cells: [
          { key: "deadline", content: <Link href={r.sourceUrl} openNewTab>{r.name}</Link> },
          { key: "date", content: r.date ? `${r.approx ? "about " : ""}${r.date}` : "none" },
          { key: "left", content: <Lozenge appearance={daysTone(r)} isBold={r.inEffect}>{daysLabel(r)}</Lozenge> },
          { key: "items", content: String(r.items) },
          { key: "repos", content: r.repos.join(", ") },
        ],
      }))}
      emptyView={<Text>No deadlines found in the code read so far.</Text>}
    />
  );
}

function RepoFindings({ repo }: { repo: RepoView }) {
  const state = STATE_LABEL[repo.state];
  const busy = repo.state === "queued" || repo.state === "running";
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Heading size="small" as="h3">
            {repo.repo}
          </Heading>
          <Lozenge appearance={state.tone}>{state.text}</Lozenge>
          {busy ? <Spinner size="small" label="Scanning" /> : null}
          <Text color="color.text.subtlest">{[scanLine(repo), shortTime(repo.finishedAt)].filter(Boolean).join(", ")}</Text>
        </Inline>
        {repo.error ? (
          <SectionMessage appearance={repo.error.kind === "rate-limited" || repo.error.kind === "network" ? "warning" : "error"} title="The last scan didn't finish">
            <Text>{repo.error.message}</Text>
          </SectionMessage>
        ) : null}
        {repo.partial ? (
          <SectionMessage appearance="warning">
            <Text>Some files couldn't be listed or downloaded, so a missing item here is not proof the code is clean.</Text>
          </SectionMessage>
        ) : null}
        {repo.syncSummary ? (
          <Text>
            Work items, {shortTime(repo.syncedAt)}: {syncLine(repo.syncSummary)}
          </Text>
        ) : null}
        {repo.state === "never" ? (
          <Text>Not scanned yet.</Text>
        ) : repo.commit ? (
          <DynamicTable
            head={{
              cells: [
                { key: "summary", content: "Finding" },
                { key: "due", content: "Due" },
                { key: "severity", content: "Severity" },
              ],
            }}
            rows={repo.items.map((i) => ({
              key: i.fingerprint,
              cells: [
                { key: "summary", content: <Link href={i.firstUrl} openNewTab>{i.summary}</Link> },
                { key: "due", content: i.due ?? "no date" },
                { key: "severity", content: <Lozenge appearance={i.severity === "error" ? "removed" : "moved"}>{i.severity}</Lozenge> },
              ],
            }))}
            rowsPerPage={10}
            emptyView={<Text>No checker matched in the files read.</Text>}
          />
        ) : null}
      </Stack>
    </Box>
  );
}

function App() {
  const [page, setPage] = useState<PageData>();
  const [error, setError] = useState<Problem>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState<"scan" | "sync" | "save">();
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const setView = (view: PageView) => setPage((p) => (p ? { ...p, view } : p));

  useEffect(() => {
    void call<PageData>("getPage").then(({ data, error }) => (data ? setPage(data) : setError(error)));
  }, []);

  // Poll only while something is in flight; stop as soon as every repo settled. `polls` moves after every attempt,
  // failed or not, so one failed request doesn't stop the polling; three in a row show the error.
  const busy = page?.view.busy === true;
  const [polls, setPolls] = useState(0);
  const failures = useRef(0);
  useEffect(() => {
    if (!busy) return;
    timer.current = setTimeout(async () => {
      const { data, error } = await call<PageView>("getView");
      if (data) {
        // Clear only an error the polling itself showed; one from a button click stays until the next click.
        if (failures.current >= 3) setError(undefined);
        failures.current = 0;
        setView(data);
      } else if (++failures.current >= 3 && error) {
        setError(error);
      }
      setPolls((n) => n + 1);
    }, POLL_MS);
    return () => clearTimeout(timer.current);
  }, [busy, polls]);

  // The "queued" notice is about scans in flight: drop it once they have all settled.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) setNotice((n) => (n?.endsWith("This page updates when the scans end.") ? undefined : n));
    wasBusy.current = busy;
  }, [busy]);

  const scan = useCallback(async (sync: boolean) => {
    setPending(sync ? "sync" : "scan");
    setNotice(undefined);
    const { data, error } = await call<EnqueueResult>("scan", { sync });
    setPending(undefined);
    if (error) return setError(error);
    setError(undefined);
    const queued = data?.queued.length ?? 0;
    const skipped = data?.skipped.length ?? 0;
    const repos = (n: number) => `${n} ${n === 1 ? "repository" : "repositories"}`;
    const parts = [
      queued ? `${repos(queued)} queued${sync ? "; work items follow when each scan ends" : ""}` : "",
      skipped ? `${repos(skipped)} already scanning (${data?.skipped.join(", ")})` : "",
    ].filter(Boolean);
    setNotice(`${parts.join(". ")}. This page updates when the scans end.`);
    const fresh = await call<PageView>("getView");
    if (fresh.data) setView(fresh.data);
  }, []);

  const save = useCallback(async (input: SettingsInput) => {
    setPending("save");
    const { data, error } = await call<PageData>("saveSettings", { ...input });
    setPending(undefined);
    if (error) return setError(error);
    setError(undefined);
    setNotice("Settings saved.");
    if (data) setPage(data);
  }, []);

  if (!page) {
    return error ? (
      <SectionMessage appearance="error" title="Deadline Radar couldn't load">
        <Text>{error.message}</Text>
      </SectionMessage>
    ) : (
      <Inline alignInline="center">
        <Spinner label="Loading Deadline Radar" />
      </Inline>
    );
  }

  const { view, access } = page;
  const hasRepos = view.settings.repos.length > 0;
  const canSync = access.create && view.settings.issueTypeId !== null;
  const settings = access.admin ? (
    <SettingsForm settings={view.settings} issueTypes={page.issueTypes} issueTypesError={page.issueTypesError} saving={pending === "save"} onSave={save} />
  ) : (
    <Text>Only project admins can change the repositories and settings.</Text>
  );

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="large" as="h1">
          Deadline Radar
        </Heading>
        <Text>
          Vendor shutdowns and breaking releases in this project's code: retired AI models, Prisma Accelerate, Postgres 18, Node 26, n8n 3.0 and more.
          Rescanned every week.
        </Text>
      </Stack>

      {error ? (
        <SectionMessage appearance="error">
          <Text>{error.message}</Text>
        </SectionMessage>
      ) : null}
      {notice ? (
        <SectionMessage appearance="information">
          <Text>{notice}</Text>
        </SectionMessage>
      ) : null}

      {!hasRepos ? (
        <Stack space="space.200">
          <EmptyState
            header="No repositories yet"
            description="Add the public GitHub or Bitbucket repositories this project ships. Deadline Radar reads them, finds code hit by upcoming shutdowns and can make a work item for each one, due before the date."
          />
          {settings}
        </Stack>
      ) : (
        <Stack space="space.200">
          <ButtonGroup label="Scan actions">
            <Button appearance="default" iconBefore="refresh" isDisabled={pending !== undefined || busy} onClick={() => scan(false)}>
              {pending === "scan" ? "Queueing..." : "Scan now"}
            </Button>
            <Button appearance="primary" isDisabled={!canSync || pending !== undefined || busy} onClick={() => scan(true)}>
              {pending === "sync" ? "Queueing..." : "Create or update work items"}
            </Button>
          </ButtonGroup>
          {!canSync ? (
            <Text color="color.text.subtlest">
              {access.create ? "A project admin has to pick a work type in Settings before work items can be made." : "Making work items needs the Create work items permission."}
            </Text>
          ) : null}
          <Tabs id="deadline-radar-tabs">
            <TabList>
              <Tab>Timeline</Tab>
              <Tab>Findings</Tab>
              <Tab>Settings</Tab>
            </TabList>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: "space.200", width: "100%" })}>
                <Timeline rows={view.timeline} />
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: "space.200", width: "100%" })}>
                <Stack space="space.200">
                  {view.repos.map((r) => (
                    <RepoFindings key={r.repo} repo={r} />
                  ))}
                </Stack>
              </Box>
            </TabPanel>
            <TabPanel>
              <Box xcss={xcss({ paddingTop: "space.200", width: "100%" })}>{settings}</Box>
            </TabPanel>
          </Tabs>
        </Stack>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
