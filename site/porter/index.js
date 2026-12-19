// Porter's public API, shared by the page, the CLI and the agent tools.
import { AdapterRegistry } from "./adapters/registry.js";
import { NetworkChecker } from "./check/network-checker.js";
import { HoconWriter } from "./emit/hocon-writer.js";
import { ManifestEmitter } from "./emit/manifest-emitter.js";
import { NetworkEmitter } from "./emit/network-emitter.js";
import { InputFileSet } from "./files.js";
import { ConversionOptions } from "./options.js";
import { ConversionReport } from "./report.js";
import { PortabilityScore } from "./score.js";
import { EXPORTERS } from "./export/exporters.js";
import { ExportNetwork } from "./export/network-reader.js";
import { parseJsonc } from "./text/jsonc.js";
import { parse as parseYaml } from "../vendor/yaml/index.js";

export { InputFile, InputFileSet } from "./files.js";
export { NetworkChecker } from "./check/network-checker.js";
export { ConversionOptions } from "./options.js";

/** The outcome of one conversion. */
export class ConversionResult {
  constructor(fields) {
    this.report = fields.report;
    this.format = fields.format || null;
    this.networkName = fields.networkName || null;
    this.networkJson = fields.networkJson || null;
    this.manifest = fields.manifest || null;
    this.hocon = fields.hocon || null;
    this.portability = fields.portability || null;
    // Map of public path -> text (manifest, network, links, discovery files).
    this.files = fields.files || new Map();
  }

  /** True when there is output and no error. */
  get ok() {
    return this.networkJson !== null && !this.report.hasErrors;
  }

  /** A compact summary for chat answers and the CLI. */
  summary() {
    return {
      ok: this.ok,
      format: this.format,
      network: this.networkName,
      front_agent: this.networkJson ? this.networkJson.tools[0].name : null,
      agents: this.networkJson ? this.networkJson.tools.map((agent) => agent.name) : [],
      inputs: this.manifest ? this.manifest.porter.inputs : [],
      portability: this.portability,
      files: [...this.files.keys()],
      report: this.report.toJSON(),
    };
  }
}

/** The outcome of exporting a network to a framework project. */
export class ExportResult {
  constructor(fields) {
    this.report = fields.report;
    this.target = fields.target || null;
    this.networkName = fields.networkName || null;
    this.files = fields.files || new Map();
  }

  get ok() {
    return this.files.size > 0 && !this.report.hasErrors;
  }

  summary() {
    return {
      ok: this.ok,
      target: this.target,
      network: this.networkName,
      files: [...this.files.keys()],
      report: this.report.toJSON(),
    };
  }
}

/** Converts agent projects into Open Agentic Web networks. */
export class Porter {
  // build_network.mjs rejects <snake_case> text as an unfilled template placeholder.
  static ANGLE_PLACEHOLDER = /<([a-z]+(?:_[a-z]+)+)>/g;

  static formats() {
    return AdapterRegistry.formats();
  }

  static exportTargets() {
    return EXPORTERS.map((exporter) => ({ id: exporter.id, label: exporter.label }));
  }

  /**
   * Write a network (JSON or HOCON text, or an object) back out as a framework project.
   * Options: {target: "adk" | "crewai", name, model}.
   */
  static export(input, options = {}) {
    const report = new ConversionReport();
    const Exporter = EXPORTERS.find((item) => item.id === options.target);
    if (!Exporter) {
      report.error("export-target", `Unknown export target "${options.target}".`, { fix: `Choose one of ${EXPORTERS.map((item) => item.id).join(", ")}.` });
      return new ExportResult({ report });
    }
    const network = ExportNetwork.read(input, options.name, report);
    if (!network) {
      return new ExportResult({ report, target: Exporter.id });
    }
    const model = typeof options.model === "string" ? options.model.trim().slice(0, 200) : "";
    const files = new Exporter(network, { model }, report).run();
    return new ExportResult({ report, target: Exporter.id, networkName: network.name, files });
  }

  /** Which formats the files look like, most likely first, without converting. */
  static detect(input) {
    const files = input instanceof InputFileSet ? input : new InputFileSet(input);
    return AdapterRegistry.candidates(files).map((adapter) => ({ id: adapter.id, label: adapter.label }));
  }

  static convert(input, rawOptions = {}) {
    const report = new ConversionReport();
    let options;
    try {
      options = new ConversionOptions(rawOptions);
    } catch (error) {
      report.error("options", error.message);
      return new ConversionResult({ report });
    }
    const files = input instanceof InputFileSet ? input : new InputFileSet(input);
    if (!files.size) {
      report.error("no-files", "No input files were given.", { fix: "Paste or upload your agent config files." });
      return new ConversionResult({ report });
    }
    const candidates = options.format === "auto" ? AdapterRegistry.candidates(files) : [AdapterRegistry.byId(options.format)].filter(Boolean);
    const Adapter = candidates[0] || null;
    if (!Adapter) {
      const known = AdapterRegistry.formats().map((format) => format.id).join(", ");
      if (options.format === "auto") {
        Porter.explainUnrecognized(files, report);
      }
      report.error("unknown-format", options.format === "auto"
        ? "These files do not look like any supported agent project."
        : `Unknown format "${options.format}".`, { fix: `Supported formats: ${known}.` });
      return new ConversionResult({ report });
    }
    if (candidates.length > 1) {
      report.warning("ambiguous-format", `These files look like ${candidates.map((item) => item.label).join(" and ")}. Converting them as ${Adapter.label}.`, {
        fix: `Convert one project at a time, or choose the format (--format ${candidates[1].id}).`,
      });
    }
    const network = new Adapter(files, options, report).convert();
    if (!network) {
      return new ConversionResult({ report, format: Adapter.id });
    }
    Porter.sanitize(network, report);
    Porter.reportModels(network, options, report);
    for (const name of network.unreachableAgents()) {
      report.warning("unreachable-agent", `Agent ${name} is not called by any other agent, so it never runs.`);
    }
    Porter.reportGrounding(network, report);
    const networkJson = NetworkEmitter.emit(network, options.model);
    const hocon = HoconWriter.write(networkJson, [
      `Agent network ${network.name}, converted by Agent Porter from ${Adapter.label}.`,
      `It is the source of ${network.name}.network.json. After editing, rebuild with upstream's`,
      "skills/agentify-website/scripts/build_network.mjs and its --manifest option.",
    ]);
    const manifest = ManifestEmitter.manifest(network, networkJson);
    const check = NetworkChecker.check(networkJson);
    check.errors.forEach((message) => report.error("runtime-validation", message));
    check.warnings.forEach((message) => report.warning("runtime-validation", message));
    return new ConversionResult({
      report,
      format: Adapter.id,
      networkName: network.name,
      networkJson,
      manifest,
      hocon,
      portability: PortabilityScore.of(networkJson, report),
      files: ManifestEmitter.publicFiles(manifest, networkJson, hocon),
    });
  }

  /** Say why no format matched: an empty file, a syntax error, or a file that is not a map. */
  static explainUnrecognized(files, report) {
    for (const file of files.files) {
      if (!file.content.trim()) {
        report.warning("empty-file", `${file.path} is empty.`, { source: file.path });
        continue;
      }
      let value;
      try {
        value = ["json", "jsonc"].includes(file.extension) ? parseJsonc(file.content) : parseYaml(file.content);
      } catch (error) {
        report.error("syntax", `Could not read ${file.path}: ${error.message}`, { source: file.path });
        continue;
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        report.warning("not-a-map", `${file.path} is not a map of settings (it is ${Array.isArray(value) ? "a list" : typeof value}).`, { source: file.path });
      }
    }
  }

  /** Rewrite <snake_case> text, which upstream's build rejects, to [snake_case]. */
  static sanitize(network, report) {
    for (const agent of network.agents.values()) {
      for (const field of ["instructions", "description"]) {
        const before = agent[field];
        agent[field] = before.replace(Porter.ANGLE_PLACEHOLDER, "[$1]");
        if (agent[field] !== before) {
          report.info("angle-placeholder", `${agent.name}: <name> markers in its ${field} became [name], because upstream's build reads them as unfilled template placeholders.`, { source: agent.sourcePath, agent: agent.name });
        }
      }
    }
  }

  /**
   * Warn when no agent can reach anything but other agents. The network still runs, but
   * spec section 6 asks for a grounded capability and the challenge's Stage 1 check fails
   * a site without one, so a visitor must not find that out only after publishing.
   */
  static reportGrounding(network, report) {
    if ([...network.agents.values()].some((agent) => agent.external.length)) {
      return;
    }
    report.warning("no-grounded-tool",
      "No agent can call a tool, only other agents. The network runs, but a site needs at least one grounded capability (an MCP server or a site action, spec section 6): the Open Agentic Web Challenge's Stage 1 check fails it without one (N10 network.grounded, P3 page.grounded).",
      { fix: "Map a tool to an MCP server that allows browser calls (on the page under 'Map Python tools to MCP servers', or --map name=https://your-server/mcp) and convert again, or add a site action to the downloaded site as upstream's skills/agentify-website/references/site_actions.md shows." });
  }

  /** Say which source models were replaced by the default model. */
  static reportModels(network, options, report) {
    const models = [...new Set([...network.agents.values()].map((agent) => agent.sourceModel).filter(Boolean))];
    if (models.length) {
      report.info("models", `Source models (${models.join(", ")}) are hints only. The network defaults to ${options.model}, and each visitor may choose another in the AI model settings.`);
    }
  }
}
