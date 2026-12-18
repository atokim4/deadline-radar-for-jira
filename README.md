# Deadline Radar for Jira

A Forge app for Jira that reads a repo and tells you which vendor shutdowns and breaking releases hit its code, with the date each one breaks. GPT-4o and GPT-4.1 stop answering on 2027-01-14, Prisma Accelerate shuts down on 2026-12-01, Claude Sonnet 4.5 retires on 2026-11-30, and so on. The app finds the lines that call them and turns each one into a Jira work item due before the date.

Status: everything below runs in tests (vitest, with an in-memory Jira and fake GitHub / Bitbucket hosts), in offline builds with the Forge CLI's own validator and bundler, and against real public repos. It is deployed (Forge production, Node 24 runtime) and was checked end to end on a Jira Cloud site and on a Rovo-enabled demo site on 2026-12-18: scans, the timeline, work item creation, rescans that update instead of duplicating, and the Rovo agent answering from the scan action.

## Install

Install it on your own Jira Cloud site with this link (Jira, production build): [install Deadline Radar](https://developer.atlassian.com/console/install/ccf4917e-131f-41f2-83a3-8d75068a3c5b?signature=AYABeJOP2fAY6RRnBhiT0Pkc%2Bu0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBm9WTDyAQsO%2FlRzG0kQQR8wAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDL8z6TqGlSYvlGIqAQIBEIA7DShhYZ5LE7jxGnVhZ7FJS1dnl4GORH2oLwxdpdtFJlx7BXC8hfZxUCnW3UtKa6nQeWTauqAlNaTEdysAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEaTdBlpMEYSxn6J3wouk5FAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMuyKU%2FvfPIXIopsYmAgEQgDu2qsHUdDjx5BO2GpSXzQDmwXL4GF2Z7iA1tWjhCeTbMpi2BNJBn4lbUwdDvde2QjbANq8yddZ6iP%2F3jwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAYg5kBnmDV7NmZHljWR9NuMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwG8lRItYhQeP%2BA55sCARCAO7BLO7X2R9uH85fVcujMeOK6cf%2B9Q49BTFOVi62xhUUj5GbCn8pJj%2FpIRfDoIpb40SV5nlXw2zBKHCxJAgAAAAAMAAAQAAAAAAAAAAAAAAAAAODIzzbzrFnIQ4t1LEDNSSD%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLXrNzM3s4ZiystXTvMy32qzMK%2Fw4PzN2yvf8uLt%2B4eyWmD3xsJNR%2Fi%2FBH2nNRSwNo5%2BxaURAC2vg4Gtop2nadvzSQ%3D&product=jira)

Then open any Jira software project, pick **Deadline Radar** in the project's tabs, paste one or more public repos and press **Scan now**. For a quick try, `father-bot/chatgpt_telegram_bot@3631d65` gives 7 findings and `Codehagen/Badget@16a677f` gives 2. The Rovo agent shows up as "Deadline Radar" in Rovo chat on sites that have Rovo.

## What it does

- **Scanner.** Ten checkers (OpenAI and Claude model retirements, Gemini 2.5, Google Custom Search, Prisma Accelerate, Deno Deploy and Val Town, Postgres 18 in Docker, n8n 3.0, Node.js 26, Supabase CLI v3 and platform changes). They are the detect-only engines from [upgrade-check-2026](https://upgrade-check-2026.netlify.app), synced into `src/scanner/` and run unchanged inside a Forge function.
- **Repo loading** from public GitHub (two API calls per scan, file texts from raw.githubusercontent.com) and public Bitbucket Cloud, at a pinned commit, through `fetch` from `@forge/api` and the egress declared in the manifest.
- **Deadlines.** Every finding is mapped to the official date it breaks on, or to "no fixed date" for things like the n8n 3.0 changes and Postgres upgrade hazards instead of a made-up one. The due date is a configurable number of days earlier.
- **Work items.** One per deadline and file, for example `GPT-4o and GPT-4.1 shut down 2027-01-14: 3 lines in bot/bot.py`. The description links every line at the scanned commit and has the fix and the CLI command that applies it.
- **Rescans update instead of adding.** Each item carries a fingerprint (repo + deadline + file, line numbers left out) as a label and an issue property. A rescan finds the item again (asking Jira to include items it created moments ago, which its search may not list yet) and only edits it when the finding changed. A due date the team changed by hand is kept unless the vendor date moves. A finding only counts as fixed when its file was read or deleted, so a file the scan skipped never gets a "fixed" comment. When a finding disappears from the code the item gets one comment; it is never closed, reopened or deleted by the app. Items the team closed stay closed.
- **Project page** (UI Kit): a timeline of deadlines with days left, findings per repo, "Scan now" and "Create or update work items", and settings for the repo list, due date buffer, work type and weekly auto-sync.
- **Weekly rescan** of every configured repo, through a Forge queue (one repo per event, one event per project at a time). It is safe if the trigger fires twice or an event is delivered twice.
- **Rovo.** A `Deadline Radar` agent with three actions, `scan-repo`, `list-deadlines` and `create-upgrade-items`, also exposed as tools through `rovo:mcp`. Inputs from the model are validated and errors come back as data the agent can relay.

## How it fits together

```mermaid
flowchart LR
  subgraph Jira["Jira Cloud (Forge)"]
    page["Project page<br/>UI Kit"] --> resolver["page resolver"]
    rovo["Rovo agent<br/>and MCP tools"] --> actions["actions<br/>scan-repo, list-deadlines,<br/>create-upgrade-items"]
    trigger["weekly trigger"] --> queue[("Forge queue<br/>one repo per event")]
    resolver --> queue
    actions --> queue
    queue --> consumer["scan consumer"]
    consumer --> scanner["10 checkers<br/>(pure TypeScript)"]
    actions --> scanner
    consumer --> sync["work item sync<br/>fingerprint dedupe"]
    sync --> rest["Jira REST<br/>items, property, comments"]
    resolver --> kvs[("Forge KVS<br/>settings, last scan")]
    consumer --> kvs
  end
  scanner -. "read files at one commit" .-> hosts["api.github.com<br/>raw.githubusercontent.com<br/>api.bitbucket.org<br/>bitbucket.org"]
```

The page and the agent never scan inline for a whole project. They put one event per repo on a Forge queue, and the consumer downloads the repo, runs the checkers, stores the result and, when asked, writes the work items. The `scan-repo` action is the one exception: it answers a chat question directly, so it reads fewer files (20 config and source files instead of the queue's 90) to stay inside Forge's 25-second limit for actions, and says how many it left out.

## Asking the agent

In Rovo chat, pick Deadline Radar and ask things like:

- "What breaks in github.com/father-bot/chatgpt_telegram_bot before March?"
- "Which shutdowns are coming up this quarter?"
- "Create work items for this project's deadlines" (inside a Jira project the key comes from the page you're on)

The agent may only quote what the actions return, so every date, file and line in its answer comes from the scan. The same three actions are tools on the `rovo:mcp` server, so an outside agent (Claude, Cursor and so on) can use them once a site admin turns on external access for the app.

## Permissions

| Scope | Why |
| --- | --- |
| `read:jira-work` | Find the app's own work items (JQL on the `deadline-radar` label), read the project's work types and create screen, check the signed-in user's project permissions. |
| `write:jira-work` | Create and update those work items, their issue property and comments. |
| `storage:app` | Project settings and the last scan per repo, kept in the app's Forge storage. |

## Privacy and data

- Outbound requests go only to `api.github.com`, `raw.githubusercontent.com`, `api.bitbucket.org` and `bitbucket.org`, to read public repos. No other service sees anything, and there is no AI call inside the app: the checkers are plain pattern and parser code.
- Code is read, scanned in memory and dropped. What's stored in the app's Forge storage is the project settings and the last scan per repo: findings with the one line each matched, capped at 20 lines per finding.
- Work items live in your Jira like any other item. The app never deletes, closes or reopens them.
- Rovo answers are made by Atlassian's model from the action results, inside your site.

Work items are written by the app, so the app checks the user's own Jira permissions first: changing settings needs project admin, creating items needs "Create work items". The project always comes from the page the user is on, never from the request.

## Limits

- **GitHub's anonymous API limit.** A scan costs two GitHub API calls (commit and tree); file texts come from raw.githubusercontent.com, which doesn't count against it. Forge apps share outbound IPs, so the 60 calls per hour GitHub allows per IP can already be used up by others. When that happens the scan stops with "GitHub's API limit for this app is used up until HH:MM UTC" and the weekly rescan tries again next week. A per-site GitHub token would fix this; it is not in this version because the app would then hold a secret, and I'd rather add that once someone needs it.
- **Big repos.** A queued scan reads up to 90 config and source files per repo, plus up to 40 SQL migrations, 2 lockfiles and 15 possible n8n workflow exports, ranked so the files the checkers care about come first (package.json, Prisma schemas, Dockerfiles and compose files, CI workflows, env examples, then source). Files over 1 MB (8 MB for lockfiles) are skipped. Every result says how many files it left out, and the agent repeats that, so an empty result on a big repo isn't read as "clean".
- **Detect only.** The app points at lines and gives the fix and the CLI command. It doesn't open pull requests or touch your code.

## Why a Jira app can't read Bitbucket's private repos (yet)

A Forge app installed in Jira can't call the Bitbucket product API: cross-app access covers Jira and Confluence only, and Bitbucket is limited to the Global Apps early access program. So the app reads public repos over plain HTTPS for now.

## Run it

Node 22 or later.

```sh
npm install
npm run check            # tsc + vitest
```

Without an Atlassian login you can still check the manifest and build the exact bundles Forge would deploy:

```sh
npm i -g @forge/cli@15.1.0     # or set FORGE_CLI_DIR to a folder where it's installed
npm run forge:validate     # manifest.yml against the CLI's own schema
npm run forge:bundle       # backend: webpack + ts-loader as the CLI does it, then checks every handler is exported
npm run forge:ui           # project page: the CLI's UI Kit build
```

Deploying your own copy needs an Atlassian developer account: `forge register`, `forge deploy`, `forge install`.

## Layout

```
manifest.yml           Forge modules, scopes and egress
src/index.ts           function handlers
src/forge/             actions, page resolver, permission checks, queue and trigger handlers
src/frontend/          the project page (UI Kit)
src/jira/              ADF descriptions, Jira REST calls, the sync that creates and updates items
src/jobs/              queueing scans, running one, the weekly rescan
src/store/             settings and stored scans in Forge KVS
src/repos/             GitHub and Bitbucket loaders, repo input parsing
src/scan/              checker registry, deadline mapping, work item drafts
src/scanner/           generated by `npm run sync-scanner`, don't edit here
test/                  vitest, with an in-memory Jira and KVS and fake GitHub / Bitbucket hosts
```

## License

MIT
