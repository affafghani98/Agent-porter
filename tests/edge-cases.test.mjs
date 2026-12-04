// Inputs real projects contain that are easy to get wrong: odd file encodings, task
// order, broken references, odd names and mixed projects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Porter, NetworkChecker } from "../site/porter/index.js";
import { parseHocon } from "../site/runtime/hocon.js";
import { codes } from "./helpers.mjs";

const file = (path, content) => ({ path, content });
const crewAgent = "a:\n  role: R\n  goal: G\n  backstory: B\n";
const stepLines = (result) => result.networkJson.tools[0].instructions.split("\n").filter((line) => /^\d+\./.test(line));

test("CrewAI YAML: number-like task names keep their file order", () => {
  const result = Porter.convert([
    file("agents.yaml", crewAgent),
    file("tasks.yaml", "second:\n  description: first in file\n  expected_output: x\n  agent: a\n10:\n  description: second in file\n  expected_output: x\n  agent: a\n2:\n  description: third in file\n  expected_output: x\n  agent: a\n"),
  ]);
  const lines = stepLines(result);
  assert.match(lines[0], /first in file/);
  assert.match(lines[1], /second in file/);
  assert.match(lines[2], /third in file/);
});

test("CrewAI JSONC: number-like task keys in an object get an order warning", () => {
  const result = Porter.convert([file("crew.jsonc", JSON.stringify({
    name: "n",
    agents: [{ name: "a", role: "r", goal: "g", backstory: "b" }],
    tasks: { b: { description: "x", expected_output: "y", agent: "a" }, 1: { description: "x", expected_output: "y", agent: "a" } },
  }))]);
  assert.ok(codes(result).includes("crew-task-order"));
});

test("Byte-order marks and CRLF line endings are removed", () => {
  const jsonc = Porter.convert([file("crew.jsonc", "\uFEFF{\"name\":\"c\",\"agents\":[{\"name\":\"a\",\"role\":\"r\",\"goal\":\"g\",\"backstory\":\"b\"}],\"tasks\":[{\"name\":\"t\",\"description\":\"d\",\"expected_output\":\"e\",\"agent\":\"a\"}]}")]);
  assert.equal(jsonc.ok, true);
  const yaml = Porter.convert([file("root_agent.yaml", "\uFEFFname: crlf\r\ninstruction: |\r\n  one\r\n  two\r\n")]);
  assert.equal(yaml.ok, true);
  assert.doesNotMatch(JSON.stringify(yaml.networkJson), /\\r/);
});

test("CrewAI: context naming a later or unknown task is reported", () => {
  const result = Porter.convert([
    file("agents.yaml", crewAgent),
    file("tasks.yaml", "t1:\n  description: one\n  expected_output: x\n  agent: a\n  context: [t2, nope]\nt2:\n  description: two\n  expected_output: x\n  agent: a\n"),
  ]);
  assert.equal(codes(result).filter((code) => code === "crew-bad-context").length, 2);
});

test("CrewAI: a task without an agent makes the coordinator assign tasks", () => {
  const result = Porter.convert([
    file("agents.yaml", crewAgent),
    file("tasks.yaml", "t1:\n  description: one\n  expected_output: x\n"),
  ]);
  assert.ok(codes(result).includes("crew-managed"));
  assert.match(result.networkJson.tools[0].instructions, /You manage a team/);
});

test("CrewAI: an agent named like the coordinator does not collide", () => {
  const result = Porter.convert([
    file("agents.yaml", "crew_coordinator:\n  role: R\n  goal: G\n  backstory: B\n"),
    file("tasks.yaml", "t:\n  description: d\n  expected_output: e\n  agent: crew_coordinator\n"),
  ]);
  const names = result.networkJson.tools.map((agent) => agent.name);
  assert.equal(new Set(names).size, names.length);
  assert.equal(NetworkChecker.check(result.networkJson).ok, true);
});

test("ADK: a shared sub-agent (diamond) is converted once and called by both parents", () => {
  const result = Porter.convert([
    file("root_agent.yaml", "name: root\nagent_class: google.adk.agents.SequentialAgent\nsub_agents:\n  - config_path: a.yaml\n  - config_path: sub/b.yaml\n"),
    file("a.yaml", "name: a\ninstruction: A\ntools:\n  - name: AgentTool\n    args:\n      - name: agent\n        value: shared.yaml\n"),
    file("sub/b.yaml", "name: b\ninstruction: B\nsub_agents:\n  - config_path: ../shared.yaml\n"),
    file("shared.yaml", "name: shared\ninstruction: S\n"),
  ]);
  assert.equal(result.ok, true);
  const byName = Object.fromEntries(result.networkJson.tools.map((agent) => [agent.name, agent]));
  assert.deepEqual(Object.keys(byName), ["root", "a", "b", "shared"]);
  assert.ok(byName.a.tools.includes("shared"));
  assert.ok(byName.b.tools.includes("shared"));
});

test("ADK: the same name in two files gets a suffix", () => {
  const result = Porter.convert([
    file("root_agent.yaml", "name: helper\ninstruction: root\nsub_agents:\n  - config_path: x.yaml\n"),
    file("x.yaml", "name: helper\ninstruction: child\n"),
  ]);
  assert.deepEqual(result.networkJson.tools.map((agent) => agent.name), ["helper", "helper_2"]);
});

test("ADK: a workflow with no convertible sub-agents is an error", () => {
  const result = Porter.convert([
    file("root_agent.yaml", "name: fan\nagent_class: ParallelAgent\nsub_agents:\n  - config_path: p.yaml\n"),
    file("p.yaml", "name: p\nagent_class: LoopAgent\nmax_iterations: 2\n"),
  ]);
  assert.equal(result.ok, false);
  assert.ok(codes(result).includes("adk-empty-workflow"));
});

test("ADK: custom Python agent classes and code sub-agents are reported", () => {
  const custom = Porter.convert([file("root_agent.yaml", "name: c\nagent_class: my_pkg.MyAgent\n")]);
  assert.ok(codes(custom).includes("adk-custom-class"));
  const code = Porter.convert([file("root_agent.yaml", "name: r\ninstruction: x\nsub_agents:\n  - code: my_pkg.agents.helper\n")]);
  assert.equal(code.ok, true);
  assert.ok(codes(code).includes("adk-code-agent"));
});

test("Names: accents are kept as letters, emoji and spaces dropped", () => {
  const result = Porter.convert([file("root_agent.yaml", "name: \"Café Bot 🤖\"\ninstruction: Hola\n")]);
  assert.equal(result.networkName, "cafe_bot");
});

test("Placeholders: ${VAR} is text; {{name}} is a placeholder, as in ADK", () => {
  const result = Porter.convert([file("root_agent.yaml", "name: q\ninstruction: \"Use ${HOME} and {{topic}} but ask for {city}.\"\n")]);
  assert.deepEqual(result.manifest.porter.inputs, ["topic", "city"]);
  assert.match(result.networkJson.tools[0].instructions, /\$\{HOME\} and \[topic\] but ask for \[city\]/);
});

test("Text that is hard to quote survives the HOCON round trip", () => {
  const result = Porter.convert([file("root_agent.yaml", "name: q\ninstruction: |\n  Say \"\"\"hi\"\"\" # not a comment // nor this\n  end with quote\"\n")]);
  assert.deepEqual(parseHocon(result.hocon), result.networkJson);
});

test("Unrecognized files say why: empty, a list, several documents", () => {
  assert.ok(codes(Porter.convert([file("root_agent.yaml", "")])).includes("empty-file"));
  assert.ok(codes(Porter.convert([file("root_agent.yaml", "- name: a\n")])).includes("not-a-map"));
  assert.ok(codes(Porter.convert([file("root_agent.yaml", "name: a\ninstruction: x\n---\nname: b\n")])).includes("syntax"));
});

test("JSONC: an unclosed comment names its line", () => {
  const result = Porter.convert([file("crew.jsonc", "{\n\"name\": \"x\" /* oops\n}")]);
  assert.match(result.report.errors[0].message, /starts on line 2 is never closed/);
});

test("A folder with both ADK and CrewAI files gets a warning", () => {
  const result = Porter.convert([
    file("root_agent.yaml", "name: r\ninstruction: x\n"),
    file("agents.yaml", crewAgent),
    file("tasks.yaml", "t:\n  description: d\n  expected_output: e\n  agent: a\n"),
  ]);
  assert.ok(codes(result).includes("ambiguous-format"));
  assert.equal(result.format, "crewai-yaml");
  const forced = Porter.convert([file("root_agent.yaml", "name: r\ninstruction: x\n"), file("agents.yaml", crewAgent)], { format: "adk" });
  assert.equal(forced.format, "adk");
  assert.ok(!codes(forced).includes("ambiguous-format"), "an explicit format is not second-guessed");
});

test("A TODO in a source instruction fails like upstream's build", () => {
  const result = Porter.convert([file("root_agent.yaml", "name: t\ninstruction: TODO write this\n")]);
  assert.equal(result.ok, false);
  assert.ok(result.report.errors.some((entry) => /TODO/.test(entry.message)));
});

test("ADK files the root never reaches are reported, never dropped silently", () => {
  const result = Porter.convert([
    file("root_agent.yaml", "name: main\ninstruction: hi\n"),
    file("stray_agent.yaml", "name: stray\ninstruction: never called\n"),
    file("broken.yaml", "name: [unclosed\n"),
  ]);
  assert.equal(result.ok, true, "a stray file does not block the conversion");
  const unused = result.report.warnings.filter((entry) => entry.code === "adk-unused-file").map((entry) => entry.source);
  assert.deepEqual(unused.sort(), ["broken.yaml", "stray_agent.yaml"]);
});
