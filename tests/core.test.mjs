// Small building blocks: JSONC, names, placeholders, the checker, the ZIP writer and the
// site bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJsonc } from "../site/porter/text/jsonc.js";
import { UniqueNames, toIdentifier } from "../site/porter/text/names.js";
import { bracketPlaceholders } from "../site/porter/text/placeholders.js";
import { InputFileSet } from "../site/porter/files.js";
import { NetworkChecker, Porter } from "../site/porter/index.js";
import { RemoteNetwork } from "../site/porter/check/remote-network.js";
import { ZipWriter } from "../site/porter/bundle/zip-writer.js";
import { SiteBundle } from "../site/porter/bundle/site-bundle.js";
import { exampleFiles, readSiteAsset } from "./helpers.mjs";

test("JSONC: comments go, strings with // and trailing commas are handled", () => {
  const value = parseJsonc('{\n // note\n "url": "https://x//y", /* block */ "list": [1, 2,],\n}');
  assert.deepEqual(value, { url: "https://x//y", list: [1, 2] });
});

test("names: identifiers and unique suffixes", () => {
  assert.equal(toIdentifier("Senior Data Researcher"), "senior_data_researcher");
  assert.equal(toIdentifier("ParallelAgent"), "parallel_agent");
  assert.equal(toIdentifier("42 things"), "agent_42_things");
  const names = new UniqueNames();
  assert.deepEqual([names.reserve("a"), names.reserve("A"), names.reserve("a")], ["a", "a_2", "a_3"]);
});

test("placeholders: CrewAI and ADK forms become brackets", () => {
  const result = bracketPlaceholders("Research {topic} for {user:name} and {draft?}.");
  assert.equal(result.text, "Research [topic] for [name] and [draft].");
  assert.deepEqual(result.names, ["topic", "name", "draft"]);
});

test("files: paths are normalized and resolved relative to the referencing file", () => {
  const files = new InputFileSet([{ path: ".\\proj\\root.yaml", content: "" }]);
  assert.ok(files.get("proj/root.yaml"));
  assert.equal(files.resolve("proj/sub/a.yaml", "../b.yaml"), "proj/b.yaml");
});

test("checker: catches the runtime's errors and upstream's text rules", () => {
  const broken = NetworkChecker.check({ tools: [{ name: "a", instructions: "Do it. TODO", tools: ["missing_agent"] }] });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.some((message) => message.includes("missing tool 'missing_agent'")));
  assert.ok(broken.errors.some((message) => message.includes("TODO")));
  assert.equal(NetworkChecker.check("{ not hocon").ok, false);
});

test("remote: a network URL splits into manifest URL and name, as spec 3.2 says", () => {
  assert.deepEqual(RemoteNetwork.resolve("https://peer.example/agents/transit"), {
    manifestUrl: "https://peer.example/agents/agent-manifest.json",
    name: "transit",
    base: "https://peer.example/agents/",
  });
  assert.throws(() => RemoteNetwork.resolve("https://peer.example/"));
});

test("zip: CRC32 and archive structure", () => {
  assert.equal(ZipWriter.crc32(new TextEncoder().encode("hello")), 0x3610a686);
  const zip = new ZipWriter();
  zip.add("a.txt", "hi");
  zip.add("dir/b.txt", new Uint8Array([1, 2, 3]));
  const bytes = zip.toBytes();
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 2);
});

test("bundle: a converted site has the page, runtime, headers and public files", async () => {
  const result = Porter.convert(await exampleFiles("crewai-research-crew"));
  const files = await SiteBundle.files(result, readSiteAsset);
  for (const path of ["index.html", "site.js", "assistant.css", "_headers", "README.md", "agent-manifest.json",
    "research_crew.network.json", "research_crew.hocon", "links.json", "runtime/index.js", "runtime/sandbox-worker.js"]) {
    assert.ok(files.has(path), path);
  }
  assert.match(files.get("_headers"), /\/research_crew\.network\.json\n {2}Access-Control-Allow-Origin: \*/);
  assert.doesNotMatch(files.get("index.html"), /<script>/, "no inline script, for a strict CSP");
});

test("grounding: a network with only agent calls is warned about Stage 1, a mapped tool clears it", async () => {
  const bare = Porter.convert(await exampleFiles("crewai-support-crew"));
  assert.equal(bare.ok, true, "the warning does not stop the download");
  const warning = bare.report.entries.find((entry) => entry.code === "no-grounded-tool");
  assert.equal(warning?.level, "warning");
  assert.match(warning.message, /N10 network\.grounded/);
  assert.match(warning.fix, /--map name=https:\/\/your-server\/mcp/);
  assert.equal(warning.agent ?? null, null, "a network-wide warning leaves each agent's score alone");
  const mapped = Porter.convert(await exampleFiles("crewai-support-crew"), { toolMap: { ticket_lookup: "https://tools.example.com/mcp" } });
  assert.equal(mapped.report.entries.some((entry) => entry.code === "no-grounded-tool"), false);
  assert.deepEqual(mapped.portability.agents.map((agent) => agent.name), bare.portability.agents.map((agent) => agent.name));
});
