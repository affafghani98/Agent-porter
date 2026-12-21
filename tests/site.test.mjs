// Porter's own agentic site: the page operations the buttons and the assistant share,
// the registered actions and the bridge other agent sites call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PorterPage, SECURITY_PARTNER } from "../site/app.js";
import { registerActions as registerSiteActions } from "../site/site-actions.js";
import { registerActions as registerBridgeActions } from "../site/bridge/bridge-actions.js";
import { SITE, exampleFiles } from "./helpers.mjs";

/** Collect action definitions the way the runtime's registry receives them. */
function collect(register) {
  const definitions = {};
  register({ register: (definition) => { definitions[definition.name] = definition; } });
  return definitions;
}

test("page: set files, convert, read an output, undo", async () => {
  const page = new PorterPage();
  const before = page.version;
  assert.equal(page.setFiles(await exampleFiles("crewai-research-crew")).ok, true);
  const summary = page.convert();
  assert.equal(summary.ok, true);
  assert.ok(page.version > before);
  const output = page.outputFile("research_crew.network.json");
  assert.equal(output.ok, true);
  assert.equal(JSON.parse(output.text).tools[0].name, "research_crew_coordinator");
  assert.equal(page.setFiles([{ path: "x.yaml", content: "a: 1" }]).canUndo, true);
  assert.equal(page.undoFiles().ok, true);
  assert.equal(page.files.length, 2);
  assert.equal(page.result, null, "changing files clears the old result");
});

test("page: refusals change nothing", () => {
  const page = new PorterPage();
  const version = page.version;
  assert.equal(page.setFiles([{ path: "a.yaml", content: "" }, { path: "./a.yaml", content: "" }]).ok, false);
  assert.equal(page.setOptions({ toolMap: { t: "http://example.com/mcp" } }).ok, false);
  assert.equal(page.convert().ok, false);
  assert.equal(page.outputFile("agent-manifest.json").ok, false);
  assert.equal(page.version, version);
});

test("actions: every agentTools name is registered by the page or the bridge", async () => {
  const manifest = JSON.parse(await readFile(fileURLToPath(new URL("agent-manifest.json", SITE)), "utf8"));
  const site = collect(registerSiteActions);
  const bridge = collect(registerBridgeActions);
  const names = new Set([...Object.keys(site), ...Object.keys(bridge)]);
  assert.deepEqual([...names].sort(), [...manifest.actions.agentTools].sort());
  for (const definition of Object.values(site)) {
    assert.ok(["read", "write"].includes(definition.effect), `${definition.name} must be undoable or read-only`);
    assert.equal(definition.availability, undefined, `${definition.name} is local-only`);
  }
  for (const definition of Object.values(bridge)) {
    assert.equal(definition.effect, "read");
    assert.deepEqual(definition.callerOrigins, ["*"]);
  }
});

test("actions: set_options changes options the assistant may change", () => {
  const site = collect(registerSiteActions);
  const answer = site.set_options.execute({ networkName: "my_net", process: "hierarchical" });
  assert.equal(answer.ok, true);
  assert.equal(answer.options.networkName, "my_net");
});

test("bridge: another site can convert and check without the page", async () => {
  const bridge = collect(registerBridgeActions);
  const converted = bridge.convert_agent_config.execute({ files: await exampleFiles("adk-trip-planner") });
  assert.equal(converted.ok, true);
  assert.equal(converted.network_json.tools[0].name, "trip_planner");
  assert.ok(JSON.stringify(converted).length < 64 * 1024);
  const checked = bridge.check_network.execute({ network: JSON.stringify(converted.network_json) });
  assert.equal(checked.ok, true);
});

test("page: every id in the HTML is unique, so each control is found by its own id", async () => {
  for (const name of ["index.html", "preview/index.html"]) {
    const html = await readFile(fileURLToPath(new URL(name, SITE)), "utf8");
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    const repeated = ids.filter((id, i) => ids.indexOf(id) !== i);
    assert.deepEqual(repeated, [], `${name} repeats ids`);
  }
});

test("network: only the read-only network_inspector asks the partner site", async () => {
  const read = async (name) => JSON.parse(await readFile(fileURLToPath(new URL(name, SITE)), "utf8"));
  const network = await read("agent_porter.network.json");
  const manifest = await read("agent-manifest.json");
  const actions = { ...collect(registerBridgeActions), ...collect(registerSiteActions) };
  const agents = network.tools.filter((tool) => tool.instructions);
  assert.deepEqual(agents.map((agent) => agent.name), ["porter_assistant", "network_inspector"]);
  const [front, inspector] = agents;
  const partners = (agent) => agent.tools.filter((tool) => /^https?:\/\//.test(tool));
  assert.ok(front.tools.includes("network_inspector"));
  assert.deepEqual(partners(front), [], "a partner's reply never reaches the agent that can change the page");
  assert.deepEqual(partners(inspector), [SECURITY_PARTNER.networkUrl]);
  for (const tool of inspector.tools.filter((name) => name.startsWith("website_"))) {
    assert.equal(actions[tool.slice("website_".length)]?.effect, "read", `${tool} must only read`);
  }
  assert.deepEqual(manifest.allowed_peers, [new URL(SECURITY_PARTNER.networkUrl).origin]);
  assert.equal(manifest.peer_policy.mode, "closed");
  assert.equal(network.link_labels[SECURITY_PARTNER.networkUrl], SECURITY_PARTNER.name);
  assert.match(inspector.instructions, /\{partner_rules\}/);
  assert.match(network.commondefs.replacement_strings.partner_rules, /give its link from website_get_security_partner\./);
});

test("actions: get_security_partner gives the same link as the page", async () => {
  const answer = await collect(registerSiteActions).get_security_partner.execute({});
  assert.deepEqual(answer, { ...SECURITY_PARTNER });
  assert.equal(new URL(answer.page).origin, new URL(answer.networkUrl).origin);
  const html = await readFile(fileURLToPath(new URL("index.html", SITE)), "utf8");
  assert.ok(html.includes(`href="${SECURITY_PARTNER.page}"`), "the page links to the partner the assistant names");
});

test("hosting: pages refuse other sites' frames, the bridge stays frameable, the worker keeps its own CSP", async () => {
  const config = JSON.parse(await readFile(fileURLToPath(new URL("vercel.json", SITE)), "utf8"));
  const rulesFor = (path) => config.headers.filter((rule) => new RegExp(`^${rule.source.replace(/\(\.\*\)/g, ".*")}$`).test(path));
  const value = (path, key) => rulesFor(path).flatMap((rule) => rule.headers).filter((h) => h.key === key).map((h) => h.value);
  for (const page of ["/", "/index.html", "/preview/index.html"]) {
    assert.deepEqual(value(page, "Content-Security-Policy"), ["frame-ancestors 'self'"], page);
    assert.deepEqual(value(page, "X-Frame-Options"), ["SAMEORIGIN"], page);
  }
  assert.deepEqual(value("/bridge/action-bridge.html", "Content-Security-Policy"), []);
  assert.deepEqual(value("/bridge/action-bridge.html", "X-Frame-Options"), []);
  assert.equal(value("/runtime/sandbox-worker.js", "Content-Security-Policy").length, 1);
  assert.match(value("/runtime/sandbox-worker.js", "Content-Security-Policy")[0], /default-src 'none'/);
  assert.match(value("/", "Permissions-Policy")[0], /camera=\(\), microphone=\(\)/);
});

test("search: robots.txt allows crawling and names the sitemap, which lists the home page", async () => {
  const read = (name) => readFile(fileURLToPath(new URL(name, SITE)), "utf8");
  const robots = await read("robots.txt");
  assert.doesNotMatch(robots, /Disallow:\s*\/\s*$/m);
  const sitemapUrl = robots.match(/^Sitemap: (\S+)$/m)[1];
  assert.equal(new URL(sitemapUrl).pathname, "/sitemap.xml");
  assert.match(await read("sitemap.xml"), /<loc>https:\/\/agent-porter-site\.vercel\.app\/<\/loc>/);
  const html = await read("index.html");
  const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(ld["@type"], "SoftwareApplication");
  assert.match(html, /<meta property="og:image" content="https:\/\/agent-porter-site\.vercel\.app\/og-image\.png">/);
});
