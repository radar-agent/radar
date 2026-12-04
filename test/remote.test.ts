// Where a repo's remote really points: git's URL (insteadOf applied), its form, the ssh alias's real host, and whether
// that host is GitHub. People keep one ssh alias per git profile (`github.com-personal`), so the URL's text isn't the
// host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parsePrRef } from "../src/forge/forge.ts";
import { forgeRepoOf } from "../src/forge/hosts.ts";
import { parseRemote, remoteUrl } from "../src/forge/remote.ts";
import { g } from "./helpers.ts";

const aliases: Record<string, string> = { "github.com-personal": "github.com", "github.com-work": "github.com", gitbox: "git.home.lan" };
const resolve = (h: string) => aliases[h] ?? h;
const known = () => ["github.com", "github.example.com"];
/** The GitHub repo a remote points at, with no hosts connected: github.com, or a host gh is logged in to. */
const github = (url: string, o: Parameters<typeof forgeRepoOf>[2]) => {
  const f = forgeRepoOf(url, [], o);
  return f && f.kind === "github" ? { host: f.host, owner: f.owner, name: f.name, slug: f.slug } : null;
};
const gh = (url: string) => github(url, { resolve, knownHosts: known });

test("every form of git URL parses to a host and a path", () => {
  assert.deepEqual(parseRemote("git@github.com:o/r.git"), {
    url: "git@github.com:o/r.git",
    host: "github.com",
    port: null,
    path: "o/r.git",
    protocol: "ssh",
  });
  assert.equal(parseRemote("github.com-personal:o/r.git")?.host, "github.com-personal", "no user part, as an ssh alias is often written");
  assert.deepEqual(parseRemote("ssh://git@github.com:2222/o/r.git"), {
    url: "ssh://git@github.com:2222/o/r.git",
    host: "github.com",
    port: 2222,
    path: "o/r.git",
    protocol: "ssh",
  });
  assert.equal(parseRemote("https://user:token@github.com/o/r")?.path, "o/r");
  assert.equal(parseRemote("git://example.org/o/r.git")?.protocol, "git");
  assert.equal(parseRemote("/srv/git/r.git")?.protocol, "file");
  assert.equal(parseRemote("../r")?.protocol, "file");
  assert.equal(parseRemote("not a url"), null);
});

test("an ssh profile alias resolves to GitHub; other hosts and shapes don't", () => {
  // The remote that broke opening PRs: the alias sits between github.com and the colon.
  assert.deepEqual(gh("git@github.com-personal:acme/app.git"), { host: "github.com", owner: "acme", name: "app", slug: "acme/app" });
  assert.equal(gh("github.com-work:org/repo")?.slug, "org/repo");
  assert.equal(gh("https://github.com/o/r.git/")?.slug, "o/r");
  assert.equal(gh("ssh://git@ssh.github.com:443/o/r.git")?.host, "github.com", "GitHub's ssh-over-443 host");
  assert.equal(gh("git@github.example.com:team/app.git")?.host, "github.example.com", "a GitHub Enterprise host gh is logged in to");
  assert.equal(gh("gitbox:me/repo.git"), null, "an alias for a Forgejo box isn't GitHub");
  assert.equal(gh("https://notgithub.com/o/r"), null);
  assert.equal(gh("https://github.com.evil.example/o/r"), null, "a host that only starts with github.com isn't GitHub");
  assert.equal(gh("https://github.com/o/r/extra"), null, "GitHub repos are owner/name");
  assert.equal(gh("/srv/git/r.git"), null);
});

test("git's own URL for a remote: insteadOf rewrites apply, and ssh -G resolves a real alias", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-remote-"));
  try {
    g(dir, "init", "-q");
    g(dir, "config", "url.git@github.com-personal:.insteadOf", "personal:");
    g(dir, "remote", "add", "origin", "personal:acme/app.git");
    assert.equal(remoteUrl(dir, "origin"), "git@github.com-personal:acme/app.git");
    assert.equal(remoteUrl(dir, "nope"), null);
    // ssh's own resolution, from an ssh config like a profile setup's (read with -F, so the person's isn't touched).
    const cfg = join(dir, "ssh_config");
    writeFileSync(cfg, "Host github.com-personal\n  HostName github.com\n  IdentityFile ~/.ssh/personal\n");
    const viaSsh = (h: string) => /^hostname\s+(\S+)$/m.exec(execFileSync("ssh", ["-F", cfg, "-G", h], { encoding: "utf8" }))?.[1] ?? h;
    assert.equal(viaSsh("github.com-personal"), "github.com");
    const r = github(remoteUrl(dir, "origin") as string, { resolve: viaSsh, knownHosts: () => ["github.com"] });
    assert.equal(r?.slug, "acme/app");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a PR named by URL, on github.com or an Enterprise host, or as owner/name#n", () => {
  assert.deepEqual(parsePrRef("https://github.com/o/r/pull/12"), { owner: "o", name: "r", number: 12 });
  assert.deepEqual(parsePrRef("https://github.example.com/team/app/pull/7/files#diff-1"), { owner: "team", name: "app", number: 7 });
  assert.deepEqual(parsePrRef("o/r#3"), { owner: "o", name: "r", number: 3 });
  assert.equal(parsePrRef("https://github.com/o/r/issues/3"), null);
});
