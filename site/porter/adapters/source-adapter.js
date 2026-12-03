// The base class of every source format. One adapter instance handles one conversion.
import { parse as parseYamlText } from "../../vendor/yaml/index.js";
import { parseJsonc } from "../text/jsonc.js";
import { UniqueNames } from "../text/names.js";

/**
 * Turns the files of one source project into a PortableNetwork.
 *
 * Subclasses set the static id, label and description, and implement detect() and
 * convert(). They report everything they change or cannot carry over.
 */
export class SourceAdapter {
  static id = "";
  static label = "";
  static description = "";

  constructor(files, options, report) {
    this.files = files;
    this.options = options;
    this.report = report;
    this.names = new UniqueNames();
  }

  /** Say how sure this adapter is that the files are in its format. */
  static detect(files) {
    return 0;
  }

  convert() {
    throw new Error(`${this.constructor.name} must implement convert().`);
  }

  /** Parse a YAML file, reporting a syntax error instead of throwing. */
  readYaml(file) {
    try {
      return parseYamlText(file.content);
    } catch (error) {
      this.report.error("yaml-syntax", `Could not read ${file.path}: ${error.message}`, {
        source: file.path,
        fix: "Fix the YAML syntax; the file must load in the source framework too.",
      });
      return undefined;
    }
  }

  /**
   * Parse a YAML map whose key order matters (CrewAI tasks run in file order). A plain
   * object would move number-like keys such as "2" and "10" to the front.
   */
  readYamlEntries(file) {
    let parsed;
    try {
      parsed = parseYamlText(file.content, { mapAsMap: true });
    } catch (error) {
      this.report.error("yaml-syntax", `Could not read ${file.path}: ${error.message}`, {
        source: file.path,
        fix: "Fix the YAML syntax; the file must load in the source framework too.",
      });
      return undefined;
    }
    if (!(parsed instanceof Map)) {
      return null;
    }
    return [...parsed].map(([key, value]) => [String(key), SourceAdapter.plain(value)]);
  }

  /** Turn Maps from an order-keeping parse back into plain objects, below the top level. */
  static plain(value) {
    if (value instanceof Map) {
      return Object.fromEntries([...value].map(([key, item]) => [String(key), SourceAdapter.plain(item)]));
    }
    return Array.isArray(value) ? value.map(SourceAdapter.plain) : value;
  }

  /** Parse a JSONC file, reporting a syntax error instead of throwing. */
  readJsonc(file) {
    try {
      return parseJsonc(file.content);
    } catch (error) {
      this.report.error("jsonc-syntax", `Could not read ${file.path}: ${error.message}`, {
        source: file.path,
        fix: "Fix the JSON syntax; comments and trailing commas are fine.",
      });
      return undefined;
    }
  }

  /** Connect a source tool to an MCP server when the user mapped it (--map name=url). */
  mapTool(agent, toolName, source) {
    const url = this.options.toolUrl(toolName);
    if (!url) {
      return false;
    }
    agent.addExternal({ url: url });
    this.report.info("tool-mapped", `Tool "${toolName}" of ${agent.name} now calls the MCP server ${url}. The visitor approves the server before its first call.`, {
      source: source,
      agent: agent.name,
    });
    return true;
  }

  /** Static helper for detect(): parse YAML without reporting. */
  static quietYaml(file) {
    try {
      return parseYamlText(file.content);
    } catch {
      return undefined;
    }
  }

}

/** Say whether a value is a plain object (not an array or null). */
export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read a value as trimmed text, or "" when it is not a string. */
export function text(value) {
  return typeof value === "string" ? value.trim() : "";
}
