// Writes HOCON in the subset the browser runtime parses (runtime/hocon.js): comments,
// quoted keys, triple-quoted strings, objects and arrays. No includes or substitutions.

/** Serializes plain data to readable HOCON. */
export class HoconWriter {
  static write(value, header = []) {
    const comments = header.map((line) => `# ${line}`.trimEnd()).join("\n");
    return `${comments ? `${comments}\n` : ""}${HoconWriter.value(value, 0)}\n`;
  }

  static value(value, level) {
    if (Array.isArray(value)) {
      return HoconWriter.array(value, level);
    }
    if (value !== null && typeof value === "object") {
      return HoconWriter.object(value, level);
    }
    if (typeof value === "string") {
      return HoconWriter.string(value);
    }
    return JSON.stringify(value);
  }

  static object(value, level) {
    const entries = Object.entries(value);
    if (!entries.length) {
      return "{}";
    }
    const pad = HoconWriter.pad(level + 1);
    const lines = entries.map(([key, item]) => `${pad}${JSON.stringify(key)}: ${HoconWriter.value(item, level + 1)}`);
    return `{\n${lines.join(",\n")}\n${HoconWriter.pad(level)}}`;
  }

  static array(value, level) {
    if (!value.length) {
      return "[]";
    }
    const pad = HoconWriter.pad(level + 1);
    const lines = value.map((item) => `${pad}${HoconWriter.value(item, level + 1)}`);
    return `[\n${lines.join(",\n")}\n${HoconWriter.pad(level)}]`;
  }

  /**
   * Write a string: multi-line text as a triple-quoted block, which keeps instructions
   * readable, unless the text could end the block early.
   */
  static string(value) {
    const safeBlock = value.includes("\n") && !value.includes("\"\"\"") && !value.endsWith("\"");
    return safeBlock ? `"""${value}"""` : JSON.stringify(value);
  }

  static pad(level) {
    return "    ".repeat(level);
  }
}
