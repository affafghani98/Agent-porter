// How much of each source agent made it into the network, in plain numbers.

/**
 * Counts, per agent, the parts that were carried over (its instructions, every agent it
 * calls, every MCP server) against the parts the report says were left out.
 */
export class PortabilityScore {
  // Report codes for a part of an agent that did not come across.
  static LOST = new Set([
    "python-tool", "adk-built-in-tool", "adk-code-agent", "adk-graph-code", "adk-static-content",
    "adk-bad-tool", "adk-agent-tool", "adk-mcp-url",
    "adk-before-agent-callbacks", "adk-after-agent-callbacks",
    "adk-before-model-callbacks", "adk-after-model-callbacks",
    "adk-before-tool-callbacks", "adk-after-tool-callbacks",
    "adk-input-schema", "adk-output-schema",
  ]);

  /** Returns {score, kept, total, agents: [{name, score, kept, total, lost, changed}]}. */
  static of(networkJson, report) {
    const agents = networkJson.tools.map((spec) => {
      const entries = report.entries.filter((entry) => entry.agent === spec.name);
      const lost = entries.filter((entry) => PortabilityScore.LOST.has(entry.code)).map((entry) => entry.message);
      const changed = entries.filter((entry) => !PortabilityScore.LOST.has(entry.code)).map((entry) => entry.message);
      const kept = 1 + (Array.isArray(spec.tools) ? spec.tools.length : 0);
      const total = kept + lost.length;
      return { name: spec.name, score: PortabilityScore.percent(kept, total), kept, total, lost, changed };
    });
    const kept = agents.reduce((sum, agent) => sum + agent.kept, 0);
    const total = agents.reduce((sum, agent) => sum + agent.total, 0);
    return { score: PortabilityScore.percent(kept, total), kept, total, agents };
  }

  static percent(kept, total) {
    return total ? Math.round((100 * kept) / total) : 100;
  }
}
