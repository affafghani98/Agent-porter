// The framework-neutral model every adapter produces and every emitter reads.

/** One agent, already mapped to what the browser runtime can run. */
export class PortableAgent {
  constructor(fields) {
    this.name = fields.name;
    this.description = fields.description || "";
    this.instructions = fields.instructions || "";
    this.sourcePath = fields.sourcePath || null;
    this.sourceModel = fields.sourceModel || null;
    this.maxSteps = fields.maxSteps || null;
    // CrewAI allow_delegation: the agent may call its coworkers.
    this.allowDelegation = false;
    // Names of agents in the same network this agent may call.
    this.calls = [];
    // MCP descriptors ({url, tools?}) and peer network URLs.
    this.external = [];
  }

  /** Let this agent call another agent of the same network, once. */
  addCall(name) {
    if (name && name !== this.name && !this.calls.includes(name)) {
      this.calls.push(name);
    }
  }

  /** Let this agent call an MCP server or a peer network. */
  addExternal(ref) {
    const key = JSON.stringify(ref);
    if (!this.external.some((existing) => JSON.stringify(existing) === key)) {
      this.external.push(ref);
    }
  }
}

/** A whole converted network: its agents, the front agent and its inputs. */
export class PortableNetwork {
  constructor(fields) {
    this.name = fields.name;
    this.description = fields.description || "";
    this.sourceFormat = fields.sourceFormat;
    this.frontAgent = null;
    this.agents = new Map();
    // Inputs the source expected at start, such as CrewAI's {topic}.
    this.inputs = [];
    this.sampleQueries = [];
  }

  addAgent(agent) {
    if (this.agents.has(agent.name)) {
      throw new Error(`Agent "${agent.name}" was added twice.`);
    }
    this.agents.set(agent.name, agent);
    return agent;
  }

  addInput(name) {
    if (!this.inputs.includes(name)) {
      this.inputs.push(name);
    }
  }

  /**
   * The agents in emit order: the front agent first (the runtime picks the first agent
   * with instructions as front man), then breadth-first along calls, then any leftovers.
   */
  orderedAgents() {
    const order = [];
    const queue = this.frontAgent ? [this.frontAgent] : [];
    while (queue.length) {
      const name = queue.shift();
      const agent = this.agents.get(name);
      if (agent && !order.includes(agent)) {
        order.push(agent);
        queue.push(...agent.calls);
      }
    }
    for (const agent of this.agents.values()) {
      if (!order.includes(agent)) {
        order.push(agent);
      }
    }
    return order;
  }

  /** The agents nothing calls, other than the front agent. */
  unreachableAgents() {
    const seen = new Set();
    const queue = this.frontAgent ? [this.frontAgent] : [];
    while (queue.length) {
      const name = queue.shift();
      if (!seen.has(name) && this.agents.has(name)) {
        seen.add(name);
        queue.push(...this.agents.get(name).calls);
      }
    }
    return [...this.agents.keys()].filter((name) => !seen.has(name));
  }
}
