// Reads an agent network (JSON or HOCON) into plain agents an exporter can write out.
import { AgentNetwork } from "../../runtime/kernel.js";
import { parseHocon } from "../../runtime/hocon.js";
import { isObject } from "../adapters/source-adapter.js";
import { UniqueNames, toIdentifier } from "../text/names.js";

/** One agent of a network, with its calls sorted by kind. */
export class ExportAgent {
  constructor(fields) {
    this.name = fields.name;
    this.description = fields.description;
    this.instructions = fields.instructions;
    this.calls = [];
    this.mcps = [];
    this.peers = [];
  }
}

/** A network ready to export: identifiers for every agent, the front agent first. */
export class ExportNetwork {
  // {name} tokens left after the runtime's own replacement strings. Source frameworks
  // would read them as their own template variables, so they become [name].
  static TOKEN = /\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}/g;

  constructor(name, description, model) {
    this.name = name;
    this.description = description;
    this.model = model;
    this.agents = [];
  }

  get front() {
    return this.agents[0];
  }

  /** Read a network, or return null after reporting why it cannot be exported. */
  static read(input, name, report) {
    let raw = input;
    if (typeof input === "string") {
      try {
        raw = parseHocon(input);
      } catch (error) {
        report.error("export-parse", `The network does not parse: ${error.message}`);
        return null;
      }
    }
    const tools = isObject(raw) && Array.isArray(raw.tools) ? raw.tools : null;
    if (!tools || !tools.length) {
      report.error("export-shape", "The network must be an object with a non-empty \"tools\" array.");
      return null;
    }
    let config;
    try {
      config = new AgentNetwork(raw, "export").config;
    } catch (error) {
      report.error("export-shape", `The runtime could not load the network: ${error.message}`);
      return null;
    }
    const network = new ExportNetwork(
      toIdentifier(name || "agent_network", "network"),
      String(config.metadata?.description || "").trim(),
      String(config.llm_config?.model_name || "").trim(),
    );
    network.collect(config.tools, report);
    if (!network.agents.length) {
      report.error("export-no-agents", "No agent in the network has instructions, so there is nothing to export.");
      return null;
    }
    return network;
  }

  collect(tools, report) {
    const names = new UniqueNames();
    const ids = new Map();
    const specs = tools.filter((spec) => isObject(spec) && typeof spec.name === "string");
    for (const spec of specs) {
      if (typeof spec.instructions !== "string" || !spec.instructions.trim()) {
        report.warning("export-coded-tool", `${spec.name} has no instructions (a coded tool), so it was left out.`, {
          agent: spec.name,
          fix: "Rewrite it as an agent with instructions, or host it as an MCP server.",
        });
        continue;
      }
      ids.set(spec.name, names.reserve(spec.name));
    }
    for (const spec of specs.filter((item) => ids.has(item.name))) {
      const agent = new ExportAgent({
        name: ids.get(spec.name),
        description: String(spec.function?.description || "").trim(),
        instructions: this.untoken(spec.instructions.trim(), spec.name, report),
      });
      for (const ref of Array.isArray(spec.tools) ? spec.tools : []) {
        if (typeof ref === "string" && ids.has(ref)) {
          agent.calls.push(ids.get(ref));
        } else if (typeof ref === "string" && specs.some((item) => item.name === ref)) {
          continue;
        } else if (typeof ref === "string") {
          agent.peers.push(ref);
        } else if (isObject(ref) && typeof ref.url === "string") {
          agent.mcps.push({ url: ref.url, tools: Array.isArray(ref.tools) ? ref.tools.filter((tool) => typeof tool === "string") : [] });
        }
      }
      this.agents.push(agent);
    }
  }

  untoken(text, agentName, report) {
    const out = text.replace(ExportNetwork.TOKEN, "[$1]");
    if (out !== text) {
      report.info("export-tokens", `${agentName}: {name} markers became [name], so the framework does not read them as its own template variables.`, { agent: agentName });
    }
    return out;
  }

  /**
   * Agent calls without loops: one depth-first pass from every agent, dropping each call
   * that leads back to an agent still being visited. Visits each agent once.
   */
  acyclicCalls(report) {
    const byName = new Map(this.agents.map((agent) => [agent.name, agent]));
    const kept = new Map();
    const active = new Set();
    const visit = (name) => {
      kept.set(name, []);
      active.add(name);
      for (const child of byName.get(name).calls) {
        if (active.has(child)) {
          report.warning("export-cycle", `${name} calls ${child}, which leads back to ${name}. The framework loads agents as a tree, so this call was left out.`, { agent: name });
          continue;
        }
        if (!kept.has(child)) {
          visit(child);
        }
        if (!kept.get(name).includes(child)) {
          kept.get(name).push(child);
        }
      }
      active.delete(name);
    };
    for (const agent of this.agents) {
      if (!kept.has(agent.name)) {
        visit(agent.name);
      }
    }
    return kept;
  }
}
