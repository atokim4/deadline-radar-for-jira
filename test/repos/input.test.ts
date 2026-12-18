import { describe, expect, it } from "vitest";
import { RepoError } from "../../src/repos/errors";
import { parseRepoInput, refLabel } from "../../src/repos/input";

describe("parseRepoInput", () => {
  it.each([
    ["vercel/next.js", { kind: "github", owner: "vercel", repo: "next.js", ref: undefined }],
    ["https://github.com/o/r.git", { kind: "github", owner: "o", repo: "r", ref: undefined }],
    ["git@github.com:o/r.git", { kind: "github", owner: "o", repo: "r", ref: undefined }],
    ["https://github.com/o/r/tree/release-2", { kind: "github", owner: "o", repo: "r", ref: "release-2" }],
    ["o/r@feature/x", { kind: "github", owner: "o", repo: "r", ref: "feature/x" }],
    ["github:o/r", { kind: "github", owner: "o", repo: "r", ref: undefined }],
    ["bitbucket:team/app", { kind: "bitbucket", workspace: "team", repo: "app", ref: undefined }],
    ["https://bitbucket.org/team/app/src/main/", { kind: "bitbucket", workspace: "team", repo: "app", ref: "main" }],
    ["https://someone@bitbucket.org/team/app.git", { kind: "bitbucket", workspace: "team", repo: "app", ref: undefined }],
  ])("reads %s", (input, expected) => {
    expect(parseRepoInput(input)).toEqual(expected);
  });

  it.each([
    [undefined, /Name a repository/],
    [42, /Name a repository/],
    ["   ", /Name a repository/],
    ["just-a-name", /doesn't look like a repository/],
    ["https://gitlab.com/o/r", /Only public github.com and bitbucket.org/],
    ["-bad/r", /isn't a valid GitHub repository name/],
    ["o/r@bad ref", /doesn't look like|isn't a valid/],
    ["o/..", /isn't a valid GitHub/],
  ])("rejects %s with a message for people", (input, message) => {
    expect(() => parseRepoInput(input)).toThrow(RepoError);
    expect(() => parseRepoInput(input)).toThrow(message);
  });

  it("labels refs the way users wrote them", () => {
    expect(refLabel(parseRepoInput("o/r@v2"))).toBe("o/r@v2");
    expect(refLabel(parseRepoInput("bitbucket:team/app"))).toBe("bitbucket:team/app");
  });

  it("spells repo names one way and keeps URL paths inside the repo", () => {
    expect(refLabel(parseRepoInput("Acme/Chat"))).toBe("acme/chat");
    expect(refLabel(parseRepoInput("https://bitbucket.org/Team/App/src/Main"))).toBe("bitbucket:team/app@Main");
    for (const bad of ["bitbucket:../user", "bitbucket:./x", "acme/chat@..", "acme/chat@a/../b", "acme/chat@a//b"]) {
      expect(() => parseRepoInput(bad), bad).toThrow(RepoError);
    }
  });
});
