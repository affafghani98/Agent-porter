// CrewAI mapping rules, shared by the YAML and JSONC adapters.
import { CoordinatorInstructions, CoordinatorStep } from "./coordinator.js";
import { isObject, text } from "./source-adapter.js";
import { PortableAgent, PortableNetwork } from "../model.js";
import { bracketPlaceholders, BRACKET_NOTE } from "../text/placeholders.js";
import { toIdentifier } from "../text/names.js";

/** A crew read from files: plain data the builder converts. */
export class CrewSpec {
  constructor(fields) {
    this.name = fields.name;
    this.sourceFormat = fields.sourceFormat;
    this.process = fields.process || "sequential";
    this.inputs = fields.inputs || {};
    this.agents = fields.agents || [];
    this.tasks = fields.tasks || [];
    this.source = fields.source || null;
  }
}

/** Maps a CrewSpec to agents plus a coordinator that runs the tasks. */
export class CrewBuilder {
  // Agent keys that hold Python objects or runtime settings with no browser equivalent.
  static DROPPED_AGENT_KEYS = [
    "function_calling_llm", "max_iter", "max_rpm", "max_execution_time", "step_callback",
    "cache", "system_template", "prompt_template", "response_template", "allow_code_execution",
    "code_execution_mode", "max_retry_limit", "respect_context_window", "multimodal",
    "inject_date", "date_format", "reasoning", "max_reasoning_attempts", "embedder",
    "knowledge_sources", "memory", "guardrail", "planning_config",
  ];

  // Task keys with their reason.
  static DROPPED_TASK_KEYS = {
    output_file: "The browser runtime does not write files; the answer is shown in the chat.",
    output_json: "Python output classes are not carried over.",
    output_pydantic: "Python output classes are not carried over.",
    response_model: "Python output classes are not carried over.",
    converter_cls: "Python classes are not carried over.",
    callback: "Python callbacks do not run in the browser runtime.",
    guardrail: "Guardrails are not carried over; the coordinator checks the expected output instead.",
    guardrails: "Guardrails are not carried over; the coordinator checks the expected output instead.",
    human_input: "The visitor already sees every answer in the chat and can reply.",
    input_files: "Input files are not carried over.",
    condition: "Conditional tasks run every time here.",
  };

  constructor(adapter) {
    this.report = adapter.report;
    this.names = adapter.names;
    this.options = adapter.options;
    this.mapTool = adapter.mapTool.bind(adapter);
  }

  build(spec) {
    if (!spec.agents.length || !spec.tasks.length) {
      this.report.error("crew-empty", `The crew needs at least one agent and one task (found ${spec.agents.length} and ${spec.tasks.length}).`, {
        source: spec.source,
        fix: "Include both agents and tasks.",
      });
      return null;
    }
    const process = this.options.process || spec.process;
    const network = new PortableNetwork({
      name: toIdentifier(this.options.networkName || spec.name, "crew"),
      sourceFormat: spec.sourceFormat,
    });
    const agentNames = new Map();
    for (const entry of spec.agents) {
      const agent = this.buildAgent(entry, network);
      agentNames.set(entry.key, agent.name);
    }
    this.addDelegation(spec, network, agentNames);
    for (const [name, example] of Object.entries(spec.inputs)) {
      network.addInput(name);
      if (typeof example === "string" && example.trim()) {
        network.sampleQueries.push(`Run the crew. ${name}: ${example.trim()}`);
      }
    }
    const steps = spec.tasks.map((entry) => this.buildStep(entry, spec, network, agentNames));
    const coordinator = this.buildCoordinator(spec, network, steps, process, [...agentNames.values()]);
    network.frontAgent = coordinator.name;
    network.description = network.description || `Runs the ${spec.name} crew: ${spec.tasks.length} task(s) with ${spec.agents.length} agent(s).`;
    network.sampleQueries.push("What does this crew do, and what do you need from me?");
    return network;
  }

  buildAgent(entry, network) {
    const config = isObject(entry.config) ? entry.config : {};
    const settings = isObject(config.settings) ? config.settings : {};
    const merged = { ...config, ...settings };
    const role = bracketPlaceholders(text(merged.role));
    const goal = bracketPlaceholders(text(merged.goal));
    const backstory = bracketPlaceholders(text(merged.backstory));
    for (const [field, value] of [["role", role], ["goal", goal], ["backstory", backstory]]) {
      if (!value.text) {
        this.report.warning("crew-agent-field", `Agent ${entry.key} has no ${field}.`, { source: entry.source });
      }
    }
    const lines = [
      `Your role: ${role.text || entry.key}.`.replace(/\.\.$/, "."),
      goal.text ? `Your goal: ${goal.text}` : "",
      backstory.text ? `Background: ${backstory.text}` : "",
      "Do the task given in the request and answer with the expected output it describes. Use the earlier answers it includes.",
    ];
    const placeholders = [...role.names, ...goal.names, ...backstory.names];
    if (placeholders.length) {
      lines.push(BRACKET_NOTE);
      placeholders.forEach((name) => network.addInput(name));
    }
    const agent = network.addAgent(new PortableAgent({
      name: this.names.reserve(entry.key),
      description: [role.text, goal.text].filter(Boolean).join(": ") || `Crew member ${entry.key}.`,
      instructions: lines.filter(Boolean).join("\n"),
      sourcePath: entry.source,
      sourceModel: typeof merged.llm === "string" ? merged.llm : null,
    }));
    agent.allowDelegation = merged.allow_delegation === true;
    this.addTools(agent, merged.tools, entry.source);
    const dropped = CrewBuilder.DROPPED_AGENT_KEYS.filter((key) => merged[key] !== undefined);
    if (dropped.length) {
      this.report.info("crew-agent-settings", `Agent ${entry.key}: ${dropped.join(", ")} not carried over; the browser runtime has its own limits.`, { source: entry.source, agent: agent.name });
    }
    return agent;
  }

  addTools(agent, tools, source) {
    for (const tool of Array.isArray(tools) ? tools : []) {
      // Clipped: tool names come from the visitor's files and end up in report text.
      const name = (typeof tool === "string" ? tool.replace(/^custom:/, "") : text(tool?.name)).slice(0, 80);
      if (!name || this.mapTool(agent, name, source)) {
        continue;
      }
      this.report.warning("python-tool", `${agent.name} uses the tool ${name}, which is Python code and cannot run in a browser.`, {
        source: source,
        agent: agent.name,
        fix: `Publish it as an MCP server and convert again with --map ${name}=https://your-server/mcp, or remove it.`,
      });
    }
  }

  /** Let agents with allow_delegation ask their coworkers, as CrewAI does. */
  addDelegation(spec, network, agentNames) {
    for (const name of agentNames.values()) {
      const agent = network.agents.get(name);
      if (!agent.allowDelegation) {
        continue;
      }
      const coworkers = [...agentNames.values()].filter((other) => other !== name);
      coworkers.forEach((other) => agent.addCall(other));
      if (coworkers.length) {
        agent.instructions += `\nYou may ask a coworker for help: ${coworkers.join(", ")}. Ask only when you cannot finish alone.`;
        this.report.info("crew-delegation", `${name} may call its coworkers, as allow_delegation does. Each call uses the visitor's model.`, { agent: name });
      }
    }
  }

  buildStep(entry, spec, network, agentNames) {
    const config = isObject(entry.config) ? entry.config : {};
    const description = bracketPlaceholders(text(config.description));
    const expected = bracketPlaceholders(text(config.expected_output));
    [...description.names, ...expected.names].forEach((name) => network.addInput(name));
    if (!description.text) {
      this.report.warning("crew-task-field", `Task ${entry.key} has no description.`, { source: entry.source });
    }
    let agent = "";
    if (config.agent) {
      agent = agentNames.get(String(config.agent)) || "";
      if (!agent) {
        this.report.warning("crew-unknown-agent", `Task ${entry.key} names agent "${config.agent}", which is not in the crew. The coordinator will pick one.`, { source: entry.source });
      }
    }
    let task = description.text || entry.key;
    if (config.markdown === true) {
      task += " Format the answer in Markdown.";
    }
    if (config.async_execution === true) {
      this.report.info("crew-async", `Task ${entry.key} ran asynchronously in CrewAI; here it runs in order.`, { source: entry.source });
    }
    for (const [key, reason] of Object.entries(CrewBuilder.DROPPED_TASK_KEYS)) {
      if (config[key] !== undefined && config[key] !== false) {
        this.report.add(key === "output_file" || key === "human_input" ? "info" : "warning", `crew-task-${key.replace(/_/g, "-")}`, `Task ${entry.key}: ${key} was left out. ${reason}`, { source: entry.source });
      }
    }
    if (config.tools) {
      const owner = network.agents.get(agent);
      if (owner) {
        this.addTools(owner, config.tools, entry.source);
      }
    }
    const index = spec.tasks.indexOf(entry);
    let uses = index > 0 ? [index] : [];
    if (Array.isArray(config.context)) {
      uses = [];
      for (const key of config.context) {
        const position = spec.tasks.findIndex((other) => other.key === String(key)) + 1;
        if (position >= 1 && position <= index) {
          uses.push(position);
        } else {
          this.report.warning("crew-bad-context", position
            ? `Task ${entry.key} uses the answer of ${key}, which runs later, so it cannot be passed on.`
            : `Task ${entry.key} uses the answer of ${key}, which is not a task in this crew.`, {
            source: entry.source,
            fix: "Move that task earlier, or fix the name in context.",
          });
        }
      }
    }
    return new CoordinatorStep({
      agent: agent,
      label: entry.key,
      task: task,
      expectedOutput: expected.text,
      uses: uses,
    });
  }

  /** Build the front agent that runs the tasks. */
  buildCoordinator(spec, network, steps, process, members) {
    const managed = process === "hierarchical" || steps.some((step) => !step.agent);
    if (managed && process !== "hierarchical") {
      this.report.warning("crew-managed", "Some tasks have no agent, so the coordinator assigns tasks itself, like CrewAI's hierarchical process.", { source: spec.source });
    }
    const intro = `You run the ${spec.name} crew.`;
    let instructions = managed
      ? CoordinatorInstructions.managed(steps, members, intro)
      : CoordinatorInstructions.sequential(steps, intro);
    if (network.inputs.length) {
      instructions += `\nThis crew needs these values: ${network.inputs.join(", ")}. If the request does not give them, ask the visitor first. Pass them in every call, each on its own line as "name: value".`;
    }
    const coordinator = network.addAgent(new PortableAgent({
      name: this.names.reserve(`${spec.name}_coordinator`, "coordinator"),
      description: `Runs the ${spec.name} crew's tasks with its agents and returns the final result.`,
      instructions: instructions,
      sourcePath: spec.source,
      maxSteps: CoordinatorInstructions.stepBudget(steps.length * (managed ? 2 : 1)),
    }));
    members.forEach((member) => coordinator.addCall(member));
    this.report.info("crew-coordinator", `The crew's ${managed ? "hierarchical" : "sequential"} process became the coordinator ${coordinator.name}. A model now decides each call, so check it on your model.`, { source: spec.source, agent: coordinator.name });
    return coordinator;
  }
}
