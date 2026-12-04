// Google ADK Agent Config (YAML): root_agent.yaml plus sub-agent files.
// Schema: https://raw.githubusercontent.com/google/adk-python/refs/heads/main/src/google/adk/agents/config_schemas/AgentConfig.json
import { SourceAdapter, isObject, text } from "./source-adapter.js";
import { CoordinatorInstructions, CoordinatorStep } from "./coordinator.js";
import { PortableAgent, PortableNetwork } from "../model.js";
import { bracketPlaceholders, BRACKET_NOTE } from "../text/placeholders.js";
import { toIdentifier } from "../text/names.js";
import { ConversionOptions } from "../options.js";

/** Converts an ADK Agent Config project. */
export class AdkAdapter extends SourceAdapter {
  static id = "adk";
  static label = "Google ADK (Agent Config YAML)";
  static description = "root_agent.yaml and the sub-agent YAML files it references.";

  // Built-in ADK tools that only run on ADK's Python server with Gemini.
  static BUILT_IN_TOOLS = new Set([
    "google_search", "google_maps_grounding", "load_artifacts", "url_context",
    "preload_memory", "load_memory", "get_user_choice", "enterprise_web_search",
    "load_web_page", "VertexAiSearchTool", "LongRunningFunctionTool", "ExampleTool",
    "McpToolset", "MCPToolset",
  ]);

  // ADK keys Porter cannot carry into a browser network, with the reason shown.
  static DROPPED_KEYS = {
    before_agent_callbacks: "Python callbacks do not run in the browser runtime.",
    after_agent_callbacks: "Python callbacks do not run in the browser runtime.",
    before_model_callbacks: "Python callbacks do not run in the browser runtime.",
    after_model_callbacks: "Python callbacks do not run in the browser runtime.",
    before_tool_callbacks: "Python callbacks do not run in the browser runtime.",
    after_tool_callbacks: "Python callbacks do not run in the browser runtime.",
    input_schema: "Python schema classes are not carried over; the agent takes a plain-text request.",
    output_schema: "Python schema classes are not carried over; the answer is not checked against a schema.",
    model_code: "A Python model client is not carried over; the visitor's router and model are used.",
    generate_content_config: "Gemini generation settings are not carried over; the visitor's router decides.",
    disallow_transfer_to_parent: "Transfer rules are not carried over; agents answer their caller.",
    disallow_transfer_to_peers: "Transfer rules are not carried over; agents answer their caller.",
  };

  static detect(files) {
    for (const file of files.withExtension("yaml", "yml")) {
      const value = SourceAdapter.quietYaml(file);
      if (isObject(value) && value.name && ("instruction" in value || "agent_class" in value || "sub_agents" in value)) {
        return 1;
      }
    }
    return 0;
  }

  constructor(files, options, report) {
    super(files, options, report);
    // Config path -> agent name (or null when the file could not be converted).
    this.loaded = new Map();
    // Agent name -> placeholder names used in its instructions.
    this.placeholders = new Map();
    // output_key values, which are answers passed between agents rather than inputs.
    this.outputKeys = new Set();
    // Agent name -> output_key, to label its answer in a coordinator.
    this.answerLabels = new Map();
    // Agents that had the exit_loop tool.
    this.exitLoopAgents = new Set();
    this.network = null;
  }

  convert() {
    const root = this.findRoot();
    if (!root) {
      // A syntax error hides a config from findRoot(); report it rather than "not found".
      const before = this.report.errors.length;
      this.files.withExtension("yaml", "yml").forEach((file) => this.readYaml(file));
      if (this.report.errors.length > before) {
        return null;
      }
      this.report.error("adk-no-root", "No ADK agent config found.", {
        fix: "Add root_agent.yaml (created by `adk create --type=config`) and the files it references.",
      });
      return null;
    }
    const rootConfig = this.readYaml(root);
    this.network = new PortableNetwork({
      name: toIdentifier(this.options.networkName || (isObject(rootConfig) && rootConfig.name) || "adk_agent", "network"),
      description: isObject(rootConfig) ? text(rootConfig.description) : "",
      sourceFormat: AdkAdapter.id,
    });
    const front = this.loadAgent(root.path, []);
    if (!front) {
      return null;
    }
    this.network.frontAgent = front;
    this.finishPlaceholders();
    this.markLoopExits();
    this.reportUnused();
    this.network.sampleQueries.push("What can you help me with?");
    return this.network;
  }

  /** Pick the root config: root_agent.yaml, else the one no other file references. */
  findRoot() {
    const configs = this.files.withExtension("yaml", "yml").filter((file) => {
      const value = SourceAdapter.quietYaml(file);
      return isObject(value) && value.name;
    });
    const named = configs.find((file) => file.basename === "root_agent.yaml" || file.basename === "root_agent.yml");
    if (named) {
      return named;
    }
    const referenced = new Set();
    for (const file of configs) {
      for (const ref of AdkAdapter.referencedPaths(SourceAdapter.quietYaml(file))) {
        referenced.add(this.files.resolve(file.path, ref));
      }
    }
    const roots = configs.filter((file) => !referenced.has(file.path));
    if (roots.length > 1) {
      this.report.warning("adk-many-roots", `Several configs are not referenced by any other: ${roots.map((f) => f.path).join(", ")}. Converting ${roots[0].path}.`, {
        fix: "Name the root file root_agent.yaml, or convert each project on its own.",
      });
    }
    return roots[0] || configs[0] || null;
  }

  /** The config paths one config references through sub_agents and AgentTool. */
  static referencedPaths(config) {
    if (!isObject(config)) {
      return [];
    }
    const paths = [];
    for (const ref of Array.isArray(config.sub_agents) ? config.sub_agents : []) {
      if (isObject(ref) && text(ref.config_path)) {
        paths.push(text(ref.config_path));
      }
    }
    for (const tool of Array.isArray(config.tools) ? config.tools : []) {
      const agentPath = isObject(tool) && tool.name === "AgentTool" ? AdkAdapter.agentToolPath(tool) : null;
      if (typeof agentPath === "string") {
        paths.push(agentPath);
      }
    }
    return [...paths, ...AdkAdapter.graphNodes(config).files];
  }

  /**
   * The steps of a graph Workflow (agent_class: Workflow), in the order its edges first
   * name them: config files, Python steps, and the files that conditional routes lead to.
   */
  static graphNodes(config) {
    const nodes = { files: [], code: [], routes: [] };
    if (!isObject(config) || AdkAdapter.kindOf(config.agent_class) !== "graph") {
      return nodes;
    }
    const add = (node, route) => {
      if (isObject(node) && typeof node.config_path === "string") {
        add(node.config_path, route);
      } else if (isObject(node)) {
        Object.entries(node).forEach(([key, value]) => add(value, key));
      } else if (typeof node === "string" && node !== "START" && node !== "END") {
        if (/\.ya?ml$/i.test(node)) {
          if (!nodes.files.includes(node)) nodes.files.push(node);
          if (route) nodes.routes.push({ route, file: node });
        } else if (!nodes.code.includes(node)) {
          nodes.code.push(node);
        }
      }
    };
    for (const edge of Array.isArray(config.edges) ? config.edges : []) {
      (Array.isArray(edge) ? edge : [edge]).forEach((node) => add(node, null));
    }
    return nodes;
  }

  /** The config file an AgentTool points at: `agent: {config_path}` as ADK documents it, or a plain path. */
  static agentToolPath(tool) {
    const ref = AdkAdapter.toolArgs(tool).agent;
    if (typeof ref === "string") {
      return ref;
    }
    return isObject(ref) && typeof ref.config_path === "string" ? ref.config_path : null;
  }

  /**
   * Tool args as an object. The schema says a mapping; the docs also show a list of
   * {name, value} pairs, so both are accepted.
   */
  static toolArgs(tool) {
    if (Array.isArray(tool.args)) {
      return Object.fromEntries(tool.args.filter(isObject).map((arg) => [arg.name, arg.value]));
    }
    return isObject(tool.args) ? tool.args : {};
  }

  /** The agent kind from agent_class, which may be short or fully qualified. */
  static kindOf(agentClass) {
    const short = String(agentClass ?? "").split(".").pop();
    const kinds = {
      "": "llm",
      LlmAgent: "llm",
      Agent: "llm",
      SequentialAgent: "sequential",
      ParallelAgent: "parallel",
      LoopAgent: "loop",
      Workflow: "graph",
    };
    return kinds[short] || "custom";
  }

  /** Load one config file and everything it references. */
  loadAgent(path, chain) {
    if (chain.includes(path)) {
      this.report.error("adk-cycle", `Configs reference each other in a loop: ${[...chain, path].join(" -> ")}.`, { source: path });
      return null;
    }
    if (this.loaded.has(path)) {
      return this.loaded.get(path);
    }
    const file = this.files.get(path);
    if (!file) {
      this.report.error("adk-missing-file", `Referenced config ${path} is not among the input files.`, {
        source: chain[chain.length - 1],
        fix: "Add the file, keeping its folder relative to the file that references it.",
      });
      this.loaded.set(path, null);
      return null;
    }
    const config = this.readYaml(file);
    if (!isObject(config) || !text(config.name)) {
      if (config !== undefined) {
        this.report.error("adk-no-name", `${path} is not an agent config: it needs a "name".`, { source: path });
      }
      this.loaded.set(path, null);
      return null;
    }
    const kind = AdkAdapter.kindOf(config.agent_class);
    if (kind === "custom") {
      this.report.error("adk-custom-class", `${config.name} uses the custom class ${config.agent_class}, which is Python code.`, {
        source: path,
        fix: "Rewrite it as an LlmAgent config, or port its logic to an MCP server.",
      });
      this.loaded.set(path, null);
      return null;
    }
    const agent = new PortableAgent({
      name: this.names.reserve(config.name),
      description: text(config.description),
      sourcePath: path,
      sourceModel: text(config.model) || null,
    });
    this.loaded.set(path, agent.name);
    this.network.addAgent(agent);
    if (text(config.output_key)) {
      this.outputKeys.add(text(config.output_key));
      this.answerLabels.set(agent.name, text(config.output_key));
    }
    const children = this.loadChildren(config, path, [...chain, path], agent.name);
    if (kind === "llm") {
      this.buildLlmAgent(agent, config, children, path, [...chain, path]);
    } else {
      this.buildWorkflowAgent(agent, config, kind, children, path);
    }
    return agent.name;
  }

  loadChildren(config, path, chain, parent) {
    const names = [];
    for (const ref of Array.isArray(config.sub_agents) ? config.sub_agents : []) {
      if (isObject(ref) && text(ref.config_path)) {
        const name = this.loadAgent(this.files.resolve(path, text(ref.config_path)), chain);
        if (name) {
          names.push(name);
        }
      } else if (isObject(ref) && text(ref.code)) {
        this.report.warning("adk-code-agent", `Sub-agent ${ref.code} of ${config.name} is defined in Python and was left out.`, {
          source: path,
          agent: parent,
          fix: "Write it as a YAML config, or publish it as its own agentic site and call that site.",
        });
      }
    }
    for (const file of AdkAdapter.graphNodes(config).files) {
      const name = this.loadAgent(this.files.resolve(path, file), chain);
      if (name && !names.includes(name)) {
        names.push(name);
      }
    }
    return names;
  }

  /** Fill in an LLM agent: instructions, sub-agents and tools. */
  buildLlmAgent(agent, config, children, path, chain) {
    const parts = [];
    if (typeof config.static_instruction === "string" && config.static_instruction.trim()) {
      parts.push(config.static_instruction.trim());
    } else if (config.static_instruction) {
      this.report.warning("adk-static-content", `The non-text static_instruction of ${config.name} was left out.`, { source: path, agent: agent.name });
    }
    const instruction = bracketPlaceholders(text(config.instruction));
    if (instruction.text) {
      parts.push(instruction.text);
    } else {
      this.report.warning("adk-no-instruction", `${config.name} has no instruction; Porter gave it one from its description.`, { source: path });
      parts.push(`You are ${config.name}. ${agent.description || "Answer the request."}`);
    }
    this.placeholders.set(agent.name, instruction.names);
    if (children.length) {
      parts.push(`You can hand parts of a request to these agents: ${children.join(", ")}. Call one with the part it should handle, then use its answer.`);
    }
    agent.instructions = parts.join("\n\n");
    for (const child of children) {
      agent.addCall(child);
    }
    for (const tool of Array.isArray(config.tools) ? config.tools : []) {
      this.addTool(agent, tool, path, chain);
    }
    if (config.include_contents === "none") {
      this.report.info("adk-include-contents", `${config.name} had include_contents: none. Agents here only see the request they are given, which is close.`, { source: path, agent: agent.name });
    }
    this.reportDropped(config, path, agent.name);
  }

  addTool(agent, tool, path, chain) {
    // Clipped: tool names come from the visitor's files and end up in report text.
    const name = (isObject(tool) ? text(tool.name) : text(tool)).slice(0, 120);
    if (!name) {
      this.report.warning("adk-bad-tool", `A tool entry of ${agent.name} has no name and was skipped.`, { source: path, agent: agent.name });
      return;
    }
    if (this.mapTool(agent, name, path)) {
      return;
    }
    if (name === "AgentTool") {
      const target = AdkAdapter.agentToolPath(tool);
      if (typeof target !== "string") {
        this.report.warning("adk-agent-tool", `An AgentTool of ${agent.name} does not name a config file and was skipped.`, { source: path, agent: agent.name });
        return;
      }
      const child = this.loadAgent(this.files.resolve(path, target), chain);
      if (child) {
        agent.addCall(child);
        agent.instructions += `\n\nYou can ask ${child} for help: call it with a request and use its answer.`;
      }
      return;
    }
    if (/^mcp_?toolset$/i.test(name) && this.addMcpToolset(agent, tool, path)) {
      return;
    }
    if (name === "exit_loop") {
      this.exitLoopAgents.add(agent.name);
      return;
    }
    const fix = `Publish it as an MCP server and convert again with --map ${name.split(".").pop()}=https://your-server/mcp, or remove it from the agent.`;
    if (AdkAdapter.BUILT_IN_TOOLS.has(name)) {
      this.report.warning("adk-built-in-tool", `${agent.name} uses the built-in tool ${name}, which only runs on ADK's Python server.`, { source: path, agent: agent.name, fix: fix });
    } else {
      this.report.warning("python-tool", `${agent.name} uses the Python tool ${name}, which cannot run in a browser.`, { source: path, agent: agent.name, fix: fix });
    }
  }

  /**
   * An MCPToolset that names a remote server (streamable HTTP or SSE) becomes an MCP
   * call; a local stdio server cannot run in a browser and is reported like other tools.
   */
  addMcpToolset(agent, tool, path) {
    const args = AdkAdapter.toolArgs(tool);
    const params = [args.streamable_http_connection_params, args.sse_connection_params, args.connection_params].find(isObject);
    if (!params || !text(params.url)) {
      return false;
    }
    let url;
    try {
      url = ConversionOptions.checkUrl("MCPToolset", text(params.url));
    } catch (error) {
      this.report.warning("adk-mcp-url", `${agent.name}: ${error.message}`, { source: path, agent: agent.name });
      return true;
    }
    const filter = Array.isArray(args.tool_filter) ? args.tool_filter.filter((item) => typeof item === "string") : [];
    agent.addExternal(filter.length ? { url: url, tools: filter } : { url: url });
    this.report.info("adk-mcp", `${agent.name} calls the MCP server ${url}, as its MCPToolset did. The visitor approves the server before its first call.`, { source: path, agent: agent.name });
    return true;
  }

  /** Turn a Sequential, Parallel or Loop agent into a coordinator. */
  buildWorkflowAgent(agent, config, kind, children, path) {
    if (!children.length) {
      this.report.error("adk-empty-workflow", `${config.name} is a ${config.agent_class} with no sub-agents that could be converted.`, { source: path });
    }
    const steps = children.map((child) => new CoordinatorStep({ agent: child, label: this.answerLabels.get(child) }));
    const intro = agent.description ? `You are ${config.name}: ${agent.description}` : `You are ${config.name}.`;
    let calls = steps.length;
    if (kind === "graph") {
      const graph = AdkAdapter.graphNodes(config);
      for (const node of graph.code) {
        this.report.warning("adk-graph-code", `${config.name}: the workflow step ${node} is Python code and was left out.`, {
          source: path,
          agent: agent.name,
          fix: "Describe its job in a neighbouring agent's instruction, or host it as an MCP tool and map it.",
        });
      }
      if (graph.routes.length) {
        // A route back to an earlier step makes the graph a loop: repeat until the answer fits.
        const rounds = 3;
        agent.instructions = CoordinatorInstructions.loop(steps, rounds, intro);
        calls = steps.length * rounds;
        this.report.info("adk-graph-routes", `${config.name}: its conditional routes (${graph.routes.map((r) => r.route).join(", ")}) became "repeat until the result fits", capped at ${rounds} rounds.`, { source: path, agent: agent.name });
      } else {
        agent.instructions = CoordinatorInstructions.sequential(steps, intro);
      }
    } else if (kind === "sequential") {
      agent.instructions = CoordinatorInstructions.sequential(steps, intro);
    } else if (kind === "parallel") {
      agent.instructions = CoordinatorInstructions.parallel(steps, intro);
    } else {
      let rounds = Number.isInteger(config.max_iterations) && config.max_iterations > 0 ? config.max_iterations : null;
      if (!rounds) {
        rounds = 3;
        this.report.warning("adk-loop-unbounded", `${config.name} has no max_iterations; Porter capped the loop at ${rounds} rounds.`, {
          source: path,
          fix: "Set max_iterations in the source config to choose the cap.",
        });
      }
      agent.instructions = CoordinatorInstructions.loop(steps, rounds, intro);
      calls = steps.length * rounds;
    }
    agent.maxSteps = CoordinatorInstructions.stepBudget(calls);
    if (!agent.description) {
      agent.description = `Runs ${children.join(", ")} as a ${kind} workflow.`;
    }
    for (const child of children) {
      agent.addCall(child);
    }
    this.report.info("workflow-coordinator", `${config.name} (${kind}) became a coordinator agent that follows the same order. A model now decides each call, so check it on your model.`, { source: path, agent: agent.name });
  }

  /** Report every key that cannot be carried over. */
  reportDropped(config, path, agentName) {
    for (const [key, reason] of Object.entries(AdkAdapter.DROPPED_KEYS)) {
      if (config[key] !== undefined && config[key] !== null) {
        const level = key.endsWith("callbacks") || key.endsWith("schema") ? "warning" : "info";
        this.report.add(level, `adk-${key.replace(/_/g, "-")}`, `${config.name}: ${key} was left out. ${reason}`, { source: path, agent: agentName });
      }
    }
  }

  /**
   * Add the bracket note where agents use placeholders, and record the ones that are run
   * inputs rather than answers passed between agents (output_key values).
   */
  finishPlaceholders() {
    for (const [name, placeholders] of this.placeholders) {
      if (!placeholders.length) {
        continue;
      }
      const agent = this.network.agents.get(name);
      agent.instructions += `\n\n${BRACKET_NOTE}`;
      for (const placeholder of placeholders) {
        if (!this.outputKeys.has(placeholder)) {
          this.network.addInput(placeholder);
        }
      }
    }
    if (this.network.inputs.length) {
      this.report.info("inputs", `The agents expect these values in the request: ${this.network.inputs.join(", ")}.`);
    }
  }

  /** Name every YAML file the root agent never reached, so nothing is left out silently. */
  reportUnused() {
    for (const file of this.files.withExtension("yaml", "yml")) {
      if (this.loaded.has(file.path) || !file.content.trim()) {
        continue;
      }
      const value = SourceAdapter.quietYaml(file);
      if (value === undefined) {
        this.report.warning("adk-unused-file", `${file.path} has a YAML syntax error, so it was left out.`, {
          source: file.path,
          fix: "Fix the file and reference it from another agent, or remove it.",
        });
      } else if (isObject(value) && value.name) {
        this.report.warning("adk-unused-file", `${file.path} is an agent config that no agent references, so it was left out.`, {
          source: file.path,
          fix: "Reference it under sub_agents or as an AgentTool, or remove it.",
        });
      }
    }
  }

  /** Replace exit_loop with a marker the loop coordinator watches for. */
  markLoopExits() {
    for (const name of this.exitLoopAgents) {
      this.network.agents.get(name).instructions += `\n\nWhen the work is complete and the loop should stop, start your answer with "${CoordinatorInstructions.LOOP_DONE}".`;
      this.report.info("adk-exit-loop", `${name}'s exit_loop tool became a "${CoordinatorInstructions.LOOP_DONE}" marker its loop coordinator watches for.`, { agent: name });
    }
  }
}
