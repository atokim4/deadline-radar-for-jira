import type { Fetch, HttpResponse } from "../../src/repos/read";

export const SHA = "a".repeat(40);

export interface Call {
  url: string;
  headers: Record<string, string>;
}

function response(status: number, body: string, headers: Record<string, string> = {}): HttpResponse {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => h.get(n.toLowerCase()) ?? null, has: (n) => h.has(n.toLowerCase()) },
    text: async () => body,
    json: async () => JSON.parse(body),
  };
}

export interface FakeOptions {
  /** Paths whose raw download fails this many times (default: always). */
  failing?: Record<string, number>;
  /** Every API call answers 403 with an exhausted rate limit. */
  rateLimited?: boolean;
  missing?: boolean;
}

/** A GitHub that serves `files` at commit SHA: the commit, the recursive tree and raw downloads. */
export function fakeGitHub(owner: string, repo: string, files: Record<string, string>, opts: FakeOptions = {}) {
  const calls: Call[] = [];
  const failing = { ...opts.failing };
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const u = new URL(url);
    if (u.host === "api.github.com") {
      if (opts.rateLimited) return response(403, "{}", { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" });
      if (opts.missing) return response(404, "{}");
      if (u.pathname.startsWith(`/repos/${owner}/${repo}/commits/`)) return response(200, `${SHA}\n`);
      if (u.pathname === `/repos/${owner}/${repo}/git/trees/${SHA}`) {
        const tree = Object.entries(files).map(([path, text]) => ({ path, type: "blob", size: text.length }));
        return response(200, JSON.stringify({ sha: SHA, tree: [{ path: "src", type: "tree" }, ...tree], truncated: false }));
      }
    }
    if (u.host === "raw.githubusercontent.com") {
      const prefix = `/${owner}/${repo}/${SHA}/`;
      const path = decodeURIComponent(u.pathname.slice(prefix.length));
      if (path in failing && failing[path] !== 0) {
        failing[path] = (failing[path] ?? 0) - 1;
        return response(502, "bad gateway");
      }
      if (u.pathname.startsWith(prefix) && path in files) return response(200, files[path]!);
    }
    return response(404, "not found");
  };
  return { fetch, calls };
}

/** A public Bitbucket repo with `files`, listed `pageSize` entries per page. */
export function fakeBitbucket(workspace: string, repo: string, files: Record<string, string>, pageSize = 2, nextHost = "api.bitbucket.org") {
  const calls: Call[] = [];
  const base = `/2.0/repositories/${workspace}/${repo}`;
  const entries = [{ path: "src", type: "commit_directory" }, ...Object.entries(files).map(([path, text]) => ({ path, type: "commit_file", size: text.length }))];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const u = new URL(url);
    if (u.host === "api.bitbucket.org") {
      if (u.pathname === base) return response(200, JSON.stringify({ mainbranch: { name: "main" } }));
      if (u.pathname === `${base}/commit/main`) return response(200, JSON.stringify({ hash: SHA }));
      if (u.pathname === `${base}/src/${SHA}/`) {
        const page = Number(u.searchParams.get("page") ?? "1");
        const values = entries.slice((page - 1) * pageSize, page * pageSize);
        const more = page * pageSize < entries.length;
        const next = new URL(url);
        next.host = nextHost;
        next.searchParams.set("page", String(page + 1));
        return response(200, JSON.stringify({ values, ...(more ? { next: next.toString() } : {}) }));
      }
    }
    if (u.host === "bitbucket.org") {
      const prefix = `/${workspace}/${repo}/raw/${SHA}/`;
      const path = decodeURIComponent(u.pathname.slice(prefix.length));
      if (u.pathname.startsWith(prefix) && path in files) return response(200, files[path]!);
    }
    return response(404, JSON.stringify({ type: "error" }));
  };
  return { fetch, calls };
}

/** A small Node + OpenAI app that is hit by the GPT-4o shutdown, the gpt-6-luna tools trap and Prisma Accelerate. */
export const SAMPLE_APP: Record<string, string> = {
  "package.json": JSON.stringify({ name: "sample-chat", dependencies: { openai: "^5.0.0", "@prisma/extension-accelerate": "^2.0.0" } }, null, 2),
  "api/chat.ts": [
    'import OpenAI from "openai";',
    "const openai = new OpenAI();",
    "export async function reply(messages) {",
    '  return openai.chat.completions.create({ model: "gpt-4o", messages, tools: TOOLS });',
    "}",
    "export async function title(text) {",
    '  return openai.chat.completions.create({ model: "gpt-4o-mini", messages: [{ role: "user", content: text }] });',
    "}",
  ].join("\n"),
  "prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n',
  "lib/db.ts": 'import { PrismaClient } from "@prisma/client";\nimport { withAccelerate } from "@prisma/extension-accelerate";\nexport const db = new PrismaClient().$extends(withAccelerate());\n',
  "README.md": "# sample\n",
};
