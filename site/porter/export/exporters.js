// Write an agent network back out as a framework project, so nothing is locked in.
import { stringify } from "../../vendor/yaml/index.js";

const yaml = (value) => stringify(value, { lineWidth: 0 });

/** Shared steps of every target framework. */
export class NetworkExporter {
  static id = "";
  static label = "";

  constructor(network, options, report) {
    this.network = network;
    this.options = options;
    this.report = report;
  }

  reportPeers() {
    for (const agent of this.network.agents) {
      for (const peer of agent.peers) {
        this.report.warning("export-peer", `${agent.name} calls the agent network ${peer}, which ${this.constructor.label} cannot call from a config file.`, {
          agent: agent.name,
          fix: "Call it from your own code, or remove the call.",
        });
      }
    }
  }

  reportModel(target) {
    if (this.network.model && this.network.model !== target) {
      this.report.info("export-model", `The network used ${this.network.model}; the export uses ${target}. Change "model" in the files to pick another.`);
    }
  }
}

/** Google ADK Agent Config: root_agent.yaml plus one YAML file per agent. */
export class AdkExporter extends NetworkExporter {
  static id = "adk";
  static label = "Google ADK";
  static DEFAULT_MODEL = "gemini-flash-latest";

  run() {
    const model = this.options.model || AdkExporter.DEFAULT_MODEL;
    const calls = this.network.acyclicCalls(this.report);
    const fileOf = (name) => (name === this.network.front.name ? "root_agent.yaml" : `${name}.yaml`);
    const files = new Map();
    for (const agent of this.network.agents) {
      const tools = [
        ...calls.get(agent.name).map((child) => ({ name: "AgentTool", args: { agent: { config_path: fileOf(child) } } })),
        ...agent.mcps.map((mcp) => ({
          name: "MCPToolset",
          args: {
            streamable_http_connection_params: { url: mcp.url },
            ...(mcp.tools.length ? { tool_filter: mcp.tools } : {}),
          },
        })),
      ];
      const config = {
        name: agent.name,
        agent_class: "LlmAgent",
        model: model,
        ...(agent.description ? { description: agent.description } : {}),
        instruction: agent.instructions,
        ...(tools.length ? { tools: tools } : {}),
      };
      files.set(fileOf(agent.name), `# Agent ${agent.name} of ${this.network.name}, exported by Agent Porter.\n${yaml(config)}`);
    }
    this.reportPeers();
    this.reportModel(model);
    files.set("README.md", this.readme());
    return files;
  }

  readme() {
    return [
      `# ${this.network.name}`,
      "",
      "Google ADK Agent Config project exported by Agent Porter.",
      "",
      "```shell",
      "pip install google-adk",
      "adk web   # run from the folder that contains this one",
      "```",
      "",
      "Agents call each other through AgentTool. Set GOOGLE_API_KEY, or change `model` in the YAML files.",
      "",
    ].join("\n");
  }
}

/** CrewAI classic project: config/agents.yaml, config/tasks.yaml and crew.py. */
export class CrewAiExporter extends NetworkExporter {
  static id = "crewai";
  static label = "CrewAI";
  // Names crew.py cannot use as methods: Python keywords and @CrewBase's own members.
  static RESERVED = new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif",
    "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda",
    "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield",
    "false", "none", "true", "self", "crew", "agents", "tasks", "agents_config", "tasks_config",
    "handle_request",
  ]);

  run() {
    const calls = this.network.acyclicCalls(this.report);
    const taken = new Set(this.network.agents.map((agent) => agent.name));
    const key = new Map(this.network.agents.map((agent) => [agent.name, agent.name]));
    for (const name of key.keys()) {
      if (CrewAiExporter.RESERVED.has(name)) {
        let renamed = `${name}_agent`;
        for (let n = 2; taken.has(renamed); n += 1) {
          renamed = `${name}_agent_${n}`;
        }
        taken.add(renamed);
        key.set(name, renamed);
        this.report.info("export-renamed", `Agent ${name} is called ${renamed} in the crew, because crew.py cannot use "${name}" as a method name.`, { agent: name });
      }
    }
    const agents = {};
    for (const agent of this.network.agents) {
      agents[key.get(agent.name)] = {
        role: CrewAiExporter.title(agent.name),
        goal: agent.description || `Help with requests as ${agent.name}.`,
        backstory: agent.instructions,
        allow_delegation: calls.get(agent.name).length > 0,
        ...(this.options.model ? { llm: this.options.model } : {}),
        ...(agent.mcps.length ? { mcps: agent.mcps.map((mcp) => mcp.url) } : {}),
      };
    }
    const tasks = {
      handle_request: {
        description: "Handle this request: {request}",
        expected_output: "A complete answer to the request.",
        agent: key.get(this.network.front.name),
      },
    };
    const delegating = this.network.agents.filter((agent) => calls.get(agent.name).length).map((agent) => key.get(agent.name));
    if (delegating.length) {
      this.report.info("export-delegation", `${delegating.join(", ")} may hand work to coworkers (allow_delegation). CrewAI lets them ask any coworker, not only the agents they called in the network.`);
    }
    this.report.info("export-task", "The crew has one task, handle_request, run by the front agent. Start it with inputs={\"request\": \"...\"}.");
    if (this.network.agents.some((agent) => agent.mcps.length)) {
      this.report.info("export-mcps", "MCP servers are listed under mcps; CrewAI needs the crewai-tools[mcp] package for them.");
    }
    this.reportPeers();
    if (this.network.model) {
      this.report.info("export-model", `The network used ${this.network.model}; the crew uses CrewAI's default model unless you set llm on each agent.`);
    }
    const base = `src/${this.network.name}`;
    return new Map([
      [`${base}/config/agents.yaml`, yaml(agents)],
      [`${base}/config/tasks.yaml`, yaml(tasks)],
      [`${base}/crew.py`, this.crewPy(Object.keys(agents))],
      ["README.md", this.readme()],
    ]);
  }

  /** The class name: "Crew" is appended, so a name such as "none" stays valid Python. */
  get className() {
    return `${this.network.name.split("_").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join("")}Crew`;
  }

  /** The @CrewBase class. Every name in it is an identifier Porter made. */
  crewPy(names) {
    const className = this.className;
    return [
      "from crewai import Agent, Crew, Process, Task",
      "from crewai.project import CrewBase, agent, crew, task",
      "",
      "",
      "@CrewBase",
      `class ${className}:`,
      `    """${this.network.name}, exported by Agent Porter."""`,
      "",
      "    agents_config = \"config/agents.yaml\"",
      "    tasks_config = \"config/tasks.yaml\"",
      "",
      ...names.flatMap((name) => [
        "    @agent",
        `    def ${name}(self) -> Agent:`,
        `        return Agent(config=self.agents_config["${name}"])`,
        "",
      ]),
      "    @task",
      "    def handle_request(self) -> Task:",
      "        return Task(config=self.tasks_config[\"handle_request\"])",
      "",
      "    @crew",
      "    def crew(self) -> Crew:",
      "        return Crew(agents=self.agents, tasks=self.tasks, process=Process.sequential)",
      "",
    ].join("\n");
  }

  readme() {
    return [
      `# ${this.network.name}`,
      "",
      "CrewAI project exported by Agent Porter. Copy `src/` into a project made with",
      "`crewai create crew --classic`, or run the crew from your own code:",
      "",
      "```python",
      `${this.className}().crew().kickoff(inputs={"request": "your request"})`,
      "```",
      "",
    ].join("\n");
  }

  static title(name) {
    return name.split("_").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  }
}

export const EXPORTERS = [AdkExporter, CrewAiExporter];
