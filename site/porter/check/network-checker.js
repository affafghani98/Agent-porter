// Checks an emitted network with the browser runtime's own validator, plus the rules
// upstream's build_network.mjs --check enforces on text, so a converted site passes it.
import { AgentNetwork, validateNetwork } from "../../runtime/kernel.js";
import { parseHocon } from "../../runtime/hocon.js";

/** Validates network definitions, emitted by Porter or pasted by a visitor. */
export class NetworkChecker {
  // build_network.mjs rejects these in any string: template placeholders and TODOs.
  static TEMPLATE_PLACEHOLDER = /<(?:Site name|[a-z]+(?:_[a-z]+)+)>/;
  static TODO = /\bTODO\b/;
  static UNFILLED_TOKEN = /\{([A-Za-z0-9_]+)\}/g;

  static check(network) {
    const errors = [];
    const warnings = [];
    let config = network;
    if (typeof network === "string") {
      try {
        config = parseHocon(network);
      } catch (error) {
        return NetworkChecker.result([`The network does not parse: ${error.message}`], []);
      }
    }
    if (config === null || typeof config !== "object" || Array.isArray(config)) {
      return NetworkChecker.result(["The network must be an object with a \"tools\" array."], []);
    }
    const loaded = new AgentNetwork(config, "checked");
    const runtime = validateNetwork(loaded);
    errors.push(...runtime.errors);
    warnings.push(...runtime.warnings);
    const tools = Array.isArray(config.tools) ? config.tools : [];
    NetworkChecker.checkAgents(tools, errors, warnings);
    NetworkChecker.checkText(config, loaded.config, errors, warnings);
    return NetworkChecker.result(errors, warnings, {
      frontAgent: loaded.findFrontMan(),
      agents: tools.map((agent) => agent?.name).filter(Boolean),
      externals: runtime.externals,
      mcps: runtime.mcps,
    });
  }

  /** Per-agent rules: the front agent comes first, every agent is reachable and named once. */
  static checkAgents(tools, errors, warnings) {
    const names = tools.map((agent) => agent?.name);
    const duplicate = names.find((name, i) => name && names.indexOf(name) !== i);
    if (duplicate) {
      errors.push(`Agent name "${duplicate}" is used twice.`);
    }
    if (tools.length && !tools[0]?.instructions) {
      warnings.push(`The first agent, ${tools[0]?.name}, has no instructions, so it is not the front agent. Put the front agent first.`);
    }
    const reached = new Set();
    const queue = tools.length ? [tools[0].name] : [];
    while (queue.length) {
      const name = queue.shift();
      const agent = tools.find((item) => item?.name === name);
      if (agent && !reached.has(name)) {
        reached.add(name);
        queue.push(...(agent.tools || []).filter((ref) => typeof ref === "string"));
      }
    }
    for (const name of names) {
      if (name && !reached.has(name)) {
        warnings.push(`Agent ${name} cannot be reached from the front agent.`);
      }
    }
    for (const agent of tools) {
      if (agent && !agent.function?.description) {
        warnings.push(`Agent ${agent.name} has no function.description, so callers cannot tell when to use it.`);
      }
    }
  }

  /**
   * Text rules from build_network.mjs: no template placeholders, no TODOs, and no
   * {tokens} the runtime will not fill.
   */
  static checkText(raw, filtered, errors, warnings) {
    for (const [where, value] of NetworkChecker.strings(raw, "network")) {
      const placeholder = value.match(NetworkChecker.TEMPLATE_PLACEHOLDER);
      if (placeholder) {
        errors.push(`${where}: ${placeholder[0]} looks like an unfilled template placeholder; upstream's build rejects it.`);
      }
      if (NetworkChecker.TODO.test(value)) {
        errors.push(`${where}: contains TODO; upstream's build rejects it.`);
      }
    }
    for (const [where, value] of NetworkChecker.strings(filtered, "network")) {
      for (const match of value.matchAll(NetworkChecker.UNFILLED_TOKEN)) {
        warnings.push(`${where}: ${match[0]} is not defined in commondefs.replacement_strings, so the model sees it as is.`);
      }
    }
  }

  /** Walk every string value with a readable location. */
  static strings(value, where) {
    if (typeof value === "string") {
      return [[where, value]];
    }
    if (Array.isArray(value)) {
      return value.flatMap((item, i) => NetworkChecker.strings(item, `${where}[${i}]`));
    }
    if (value && typeof value === "object") {
      return Object.entries(value).flatMap(([key, item]) => NetworkChecker.strings(item, `${where}.${key}`));
    }
    return [];
  }

  static result(errors, warnings, extra = {}) {
    return {
      ok: errors.length === 0,
      errors: errors,
      warnings: warnings,
      frontAgent: null,
      agents: [],
      externals: [],
      mcps: [],
      ...extra,
    };
  }
}
