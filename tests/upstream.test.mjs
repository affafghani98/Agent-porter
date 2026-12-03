// Every converted example must pass upstream's build_network.mjs --check.
// Skipped when ../agentic-web is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Porter } from "../site/porter/index.js";
import { SiteBundle } from "../site/porter/bundle/site-bundle.js";
import { exampleFiles, readSiteAsset } from "./helpers.mjs";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BUILD = join(ROOT, "..", "agentic-web", "skills", "agentify-website", "scripts", "build_network.mjs");
const skip = existsSync(BUILD) ? false : "needs the upstream clone at ../agentic-web";

/** Run upstream's build check and return its output. */
async function upstreamCheck(hocon, manifest) {
  const { stdout } = await run(process.execPath, [BUILD, hocon, "--manifest", manifest, "--check"]);
  return stdout;
}

for (const id of ["adk-trip-planner", "crewai-research-crew", "crewai-support-crew"]) {
  test(`${id}: the converted site passes upstream's build_network.mjs --check`, { skip }, async () => {
    const result = Porter.convert(await exampleFiles(id));
    assert.equal(result.ok, true);
    const dir = await mkdtemp(join(tmpdir(), "porter-"));
    try {
      for (const [path, content] of await SiteBundle.files(result, readSiteAsset)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
      }
      const out = await upstreamCheck(join(dir, `${result.networkName}.hocon`), join(dir, "agent-manifest.json"));
      assert.match(out, /OK: these files are up to date/);
      assert.doesNotMatch(out, /WARNING|ERROR/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("Porter's own network is built and up to date", { skip }, async () => {
  const out = await upstreamCheck(join(ROOT, "site", "agent_porter.hocon"), join(ROOT, "site", "agent-manifest.json"));
  assert.match(out, /OK: these files are up to date/);
  assert.doesNotMatch(out, /WARNING|ERROR/);
});
