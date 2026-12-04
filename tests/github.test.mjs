import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHubSource } from "../site/porter/github-source.js";
import { PorterPage } from "../site/app.js";
import { Porter } from "../site/porter/index.js";

const ROOT_YAML = "name: helper\nmodel: gemini-2.5-flash\ninstruction: Help the user.\nsub_agents:\n  - config_path: sub/worker.yaml\n";
const WORKER_YAML = "name: worker\nmodel: gemini-2.5-flash\ndescription: Does the work.\ninstruction: Do the work.\n";

/** A fake GitHub: trees keyed by "ref:folder", raw files keyed by their raw path. */
function fakeGitHub({ trees = {}, raw = {}, status = null } = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (status) return new Response("{}", { status });
    if (url.startsWith(GitHubSource.API)) {
      const spec = decodeURIComponent(url.split("/git/trees/")[1].split("?")[0]);
      return trees[spec] ? Response.json(trees[spec]) : new Response("{}", { status: 404 });
    }
    const path = url.slice(GitHubSource.RAW.length + 1);
    return path in raw ? new Response(raw[path]) : new Response("", { status: 404 });
  };
  return { fetchFn, calls };
}

const blob = (path, size = 100) => ({ path, type: "blob", size });

test("github: parses repository, folder and file links", () => {
  assert.deepEqual(GitHubSource.parse("https://github.com/acme/agents"), { owner: "acme", repo: "agents", after: [] });
  assert.deepEqual(GitHubSource.parse("github.com/acme/agents.git"), { owner: "acme", repo: "agents", after: [] });
  assert.deepEqual(GitHubSource.parse("https://github.com/acme/agents/tree/main/bots/helper"), { owner: "acme", repo: "agents", after: ["main", "bots", "helper"] });
  assert.deepEqual(GitHubSource.parse("https://github.com/acme/agents/blob/main/bots/helper/root_agent.yaml").after, ["main", "bots", "helper"]);
});

test("github: refuses links that are not public github.com repositories", () => {
  for (const link of [
    "http://github.com/acme/agents",
    "https://gitlab.com/acme/agents",
    "https://github.com.evil.example/acme/agents",
    "https://evil.example/github.com/acme/agents",
    "javascript:alert(1)",
    "https://github.com/acme",
    "https://github.com/acme/agents/issues/1",
    "https://github.com/acme/agents/tree",
    "",
  ]) {
    assert.throws(() => GitHubSource.parse(link), Error, link);
  }
});

test("github: loads a folder's configs into the page with folder-relative paths", async () => {
  const { fetchFn, calls } = fakeGitHub({
    trees: { "main:bots/helper": { tree: [blob("root_agent.yaml"), blob("sub/worker.yaml"), blob("agent.py"), blob("node_modules/x/config.yaml"), { path: "sub", type: "tree" }] } },
    raw: { "acme/agents/main/bots/helper/root_agent.yaml": ROOT_YAML, "acme/agents/main/bots/helper/sub/worker.yaml": WORKER_YAML },
  });
  const page = new PorterPage();
  const result = await page.loadGitHub("https://github.com/acme/agents/tree/main/bots/helper", fetchFn);
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.source, "acme/agents/bots/helper");
  assert.deepEqual(page.files.map((file) => file.path), ["helper/root_agent.yaml", "helper/sub/worker.yaml"]);
  assert.ok(calls.every((url) => url.startsWith(GitHubSource.API) || url.startsWith(GitHubSource.RAW)));
  assert.equal(calls.filter((url) => url.includes("node_modules")).length, 0, "skipped folders are never downloaded");
  const converted = page.convert();
  assert.equal(converted.ok, true);
  assert.deepEqual(Porter.convert(page.files.map((f) => ({ path: f.path, content: f.content }))).summary().agents.sort(), ["helper", "worker"]);
});

test("github: a branch name with a slash is found by trying longer branch names", async () => {
  const { fetchFn } = fakeGitHub({
    trees: { "feature/new:bots": { tree: [blob("root_agent.yaml")] } },
    raw: { "acme/agents/feature/new/bots/root_agent.yaml": WORKER_YAML },
  });
  const page = new PorterPage();
  const result = await page.loadGitHub("https://github.com/acme/agents/tree/feature/new/bots", fetchFn);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(page.files.map((file) => file.path), ["bots/root_agent.yaml"]);
});

test("github: a repository link reads the default branch", async () => {
  const { fetchFn } = fakeGitHub({ trees: { HEAD: { tree: [blob("root_agent.yaml")] } }, raw: { "acme/agents/HEAD/root_agent.yaml": WORKER_YAML } });
  const page = new PorterPage();
  const result = await page.loadGitHub("github.com/acme/agents", fetchFn);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(page.files.map((file) => file.path), ["agents/root_agent.yaml"]);
});

test("github: clear reasons for missing, rate-limited, huge and empty folders", async () => {
  const page = new PorterPage();
  const missing = await page.loadGitHub("https://github.com/acme/agents/tree/main/nope", fakeGitHub().fetchFn);
  assert.match(missing.reason, /Could not find that folder/);
  const limited = await page.loadGitHub("https://github.com/acme/agents", fakeGitHub({ status: 403 }).fetchFn);
  assert.match(limited.reason, /60 folder lookups/);
  const huge = await page.loadGitHub("https://github.com/acme/agents", fakeGitHub({ trees: { HEAD: { tree: [], truncated: true } } }).fetchFn);
  assert.match(huge.reason, /too big/);
  const empty = await page.loadGitHub("https://github.com/acme/agents", fakeGitHub({ trees: { HEAD: { tree: [blob("README.md")] } } }).fetchFn);
  assert.match(empty.reason, /in that folder/);
  const many = await page.loadGitHub("https://github.com/acme/agents", fakeGitHub({ trees: { HEAD: { tree: Array.from({ length: 80 }, (_, i) => blob(`a${i}.yaml`)) } } }).fetchFn);
  assert.match(many.reason, /Link just the agent project folder/);
  const offline = await page.loadGitHub("https://github.com/acme/agents", async () => { throw new TypeError("Failed to fetch"); });
  assert.match(offline.reason, /Could not reach GitHub/);
  assert.equal(page.files.length, 0, "a failed load leaves the files alone");
});

test("github: oversized files are refused before download", async () => {
  const { fetchFn, calls } = fakeGitHub({ trees: { HEAD: { tree: [blob("root_agent.yaml", PorterPage.MAX_FILE_CHARS * 5)] } } });
  const result = await new PorterPage().loadGitHub("github.com/acme/agents", fetchFn);
  assert.match(result.reason, /too large/);
  assert.equal(calls.filter((url) => url.startsWith(GitHubSource.RAW)).length, 0);
});

test("github: hostile tree paths stay inside the project", async () => {
  const { fetchFn } = fakeGitHub({
    trees: { HEAD: { tree: [blob("../../escape.yaml"), blob("__proto__/root_agent.yaml")] } },
    raw: { "acme/agents/HEAD/__proto__/root_agent.yaml": WORKER_YAML },
  });
  const page = new PorterPage();
  const result = await page.loadGitHub("github.com/acme/agents", fetchFn);
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(page.files.map((file) => file.path), ["agents/__proto__/root_agent.yaml"], "the climbing path is dropped before download");
});

test("github: a GitHub that never answers times out with a clear reason", async () => {
  const saved = GitHubSource.TIMEOUT_MS;
  GitHubSource.TIMEOUT_MS = 50;
  try {
    const hang = (url, init) => new Promise((_, fail) => init.signal.addEventListener("abort", () => fail(init.signal.reason)));
    const result = await new PorterPage().loadGitHub("github.com/acme/agents", hang);
    assert.match(result.reason, /did not answer in time/);
  } finally {
    GitHubSource.TIMEOUT_MS = saved;
  }
});

test("github: files added while GitHub is loading are not overwritten", async () => {
  const page = new PorterPage();
  let release;
  const gate = new Promise((done) => { release = done; });
  const { fetchFn } = fakeGitHub({ trees: { HEAD: { tree: [blob("root_agent.yaml")] } }, raw: { "acme/agents/HEAD/root_agent.yaml": WORKER_YAML } });
  const slow = async (url, init) => { await gate; return fetchFn(url, init); };
  const pending = page.loadGitHub("github.com/acme/agents", slow);
  page.setFiles([{ path: "mine/root_agent.yaml", content: WORKER_YAML }]);
  release();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.match(result.reason, /changed while GitHub was loading/);
  assert.deepEqual(page.files.map((file) => file.path), ["mine/root_agent.yaml"]);
});
