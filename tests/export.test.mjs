// Two-way export, round trips and the portability score.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Porter, NetworkChecker } from "../site/porter/index.js";
import { PorterPage } from "../site/app.js";
import { registerActions as registerBridgeActions } from "../site/bridge/bridge-actions.js";
import { exampleFiles } from "./helpers.mjs";

const EXAMPLES = ["adk-trip-planner", "crewai-research-crew", "crewai-support-crew"];
const agent = (name, tools = [], instructions = `You are ${name}.`) => ({ name, function: { description: `${name} agent.` }, instructions, tools });
const configFiles = (result, prefix) => [...result.files]
  .filter(([path]) => /\.(ya?ml)$/.test(path))
  .map(([path, content]) => ({ path: `${prefix}/${path}`, content }));

for (const id of EXAMPLES) {
  for (const target of ["adk", "crewai"]) {
    test(`${id} -> ${target} -> back: the round trip converts and validates`, async () => {
      const converted = Porter.convert(await exampleFiles(id));
      const exported = Porter.export(converted.networkJson, { target, name: converted.networkName });
      assert.equal(exported.ok, true, JSON.stringify(exported.report.errors));
      const back = Porter.convert(configFiles(exported, converted.networkName));
      assert.equal(back.ok, true, JSON.stringify(back.report.errors));
      assert.equal(NetworkChecker.check(back.networkJson).ok, true);
      for (const name of converted.summary().agents) {
        assert.ok(back.summary().agents.includes(name), `${name} survives the round trip`);
      }
    });
  }
}

test("ADK export: root_agent.yaml is the front agent and every AgentTool names a real file", () => {
  const network = { tools: [agent("boss", ["helper", { url: "https://tools.example.com/mcp", tools: ["search"] }]), agent("helper")] };
  const exported = Porter.export(network, { target: "adk", name: "team" });
  assert.deepEqual([...exported.files.keys()].sort(), ["README.md", "helper.yaml", "root_agent.yaml"]);
  const root = exported.files.get("root_agent.yaml");
  assert.match(root, /name: boss/);
  assert.match(root, /agent:\n\s+config_path: helper\.yaml/);
  assert.match(root, /streamable_http_connection_params:\n\s+url: https:\/\/tools\.example\.com\/mcp/);
  const back = Porter.convert([...exported.files].filter(([p]) => p.endsWith(".yaml")).map(([path, content]) => ({ path, content })));
  assert.deepEqual(back.networkJson.tools[0].tools, ["helper", { url: "https://tools.example.com/mcp", tools: ["search"] }], "the MCP server comes back");
});

test("Export drops call loops with a warning instead of looping forever", () => {
  const exported = Porter.export({ tools: [agent("a", ["b"]), agent("b", ["a"])] }, { target: "adk" });
  assert.equal(exported.ok, true);
  assert.ok(exported.report.warnings.some((entry) => entry.code === "export-cycle"));
  assert.doesNotMatch(exported.files.get("b.yaml"), /AgentTool/);
});

test("Export of 30 agents that all call each other stays fast", () => {
  const names = Array.from({ length: 30 }, (_, i) => `agent_${i}`);
  const network = { tools: names.map((name) => agent(name, names.filter((other) => other !== name))) };
  const started = Date.now();
  for (const target of ["adk", "crewai"]) {
    assert.equal(Porter.export(network, { target }).ok, true);
  }
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});

test("CrewAI export: names crew.py cannot use are renamed, and the class name stays valid", () => {
  const exported = Porter.export({ tools: [agent("class", ["crew"]), agent("crew")] }, { target: "crewai", name: "none" });
  const crewPy = exported.files.get("src/none/crew.py");
  assert.match(crewPy, /class NoneCrew:/);
  assert.match(crewPy, /def class_agent\(self\)/);
  assert.match(crewPy, /def crew_agent\(self\)/);
  assert.doesNotMatch(crewPy, /def class\(|def crew\(self\) -> Agent/);
  assert.match(exported.files.get("src/none/config/tasks.yaml"), /agent: class_agent/);
});

test("Export: peers are reported, tokens become [name], replacement strings are filled", () => {
  const network = {
    commondefs: { replacement_strings: { tone: "friendly" } },
    tools: [agent("a", ["https://peer.example/net"], "Be {tone}. Ask about {topic}.")],
  };
  const exported = Porter.export(network, { target: "crewai" });
  assert.ok(exported.report.warnings.some((entry) => entry.code === "export-peer"));
  const agents = exported.files.get("src/agent_network/config/agents.yaml");
  assert.match(agents, /Be friendly\. Ask about \[topic\]\./);
});

test("Export refuses bad input with a report, never a crash", () => {
  for (const [input, options] of [
    ["{ not hocon", { target: "adk" }],
    [{ tools: [] }, { target: "adk" }],
    [{ tools: [{ name: "coded", class: "x.Y" }] }, { target: "crewai" }],
    [{ tools: [agent("a")] }, { target: "langgraph" }],
    [null, { target: "adk" }],
  ]) {
    const result = Porter.export(input, options);
    assert.equal(result.ok, false);
    assert.ok(result.report.errors.length > 0);
  }
});

test("Portability score: lost parts lower each agent's share", async () => {
  const trip = Porter.convert(await exampleFiles("adk-trip-planner")).portability;
  const byName = Object.fromEntries(trip.agents.map((entry) => [entry.name, entry]));
  assert.equal(byName.draft_writer.score, 100);
  assert.equal(byName.budget_helper.score, 50);
  assert.equal(byName.budget_helper.lost.length, 1);
  assert.ok(trip.score > 0 && trip.score < 100);
  assert.equal(Porter.convert(await exampleFiles("crewai-research-crew")).portability.score, 100);
  const mapped = Porter.convert(await exampleFiles("crewai-support-crew"), { toolMap: { ticket_lookup: "https://tools.example.com/mcp" } });
  assert.equal(mapped.portability.agents.find((entry) => entry.name === "triager").score, 100, "a mapped tool counts as carried over");
});

test("Page: export the last conversion, read a file, zip it; the bridge returns files", async () => {
  const page = new PorterPage();
  assert.equal(page.exportNetwork("", "adk").ok, false, "nothing to export yet");
  page.setFiles(await exampleFiles("crewai-research-crew"));
  page.convert();
  const answer = page.exportNetwork("", "adk");
  assert.equal(answer.ok, true);
  assert.equal(answer.network, "research_crew");
  assert.match(page.exportedFile("root_agent.yaml").text, /name: research_crew_coordinator/);
  const zip = page.exportZip();
  assert.deepEqual([...zip.slice(0, 2)], [0x50, 0x4b]);
  const bridge = {};
  registerBridgeActions({ register: (definition) => { bridge[definition.name] = definition; } });
  const remote = bridge.export_network.execute({ network: page.result.files.get("research_crew.network.json"), target: "crewai" });
  assert.equal(remote.ok, true);
  assert.ok(remote.files["src/agent_network/crew.py"]);
  assert.ok(JSON.stringify(remote).length < 64 * 1024);
});
