// The conversion report: everything Porter changed, approximated or could not carry over.
// Porter never drops a feature silently, so every adapter writes here.

/** One report line. */
export class ReportEntry {
  constructor(level, code, message, details = {}) {
    this.level = level;
    this.code = code;
    this.message = message;
    this.source = details.source || null;
    this.agent = details.agent || null;
    this.fix = details.fix || null;
  }
}

/** Collects report entries for one conversion. */
export class ConversionReport {
  static LEVELS = ["error", "warning", "info"];

  constructor() {
    this.entries = [];
  }

  add(level, code, message, details = {}) {
    if (!ConversionReport.LEVELS.includes(level)) {
      throw new Error(`Unknown report level "${level}".`);
    }
    const entry = new ReportEntry(level, code, message, details);
    this.entries.push(entry);
    return entry;
  }

  error(code, message, details) {
    return this.add("error", code, message, details);
  }

  warning(code, message, details) {
    return this.add("warning", code, message, details);
  }

  info(code, message, details) {
    return this.add("info", code, message, details);
  }

  get errors() {
    return this.entries.filter((entry) => entry.level === "error");
  }

  get warnings() {
    return this.entries.filter((entry) => entry.level === "warning");
  }

  /** True when the output must not be used. */
  get hasErrors() {
    return this.errors.length > 0;
  }

  /** Plain data for JSON output and for the agent tools. */
  toJSON() {
    const plain = this.entries.map((entry) => ({ ...entry }));
    return {
      ok: !this.hasErrors,
      errors: this.errors.length,
      warnings: this.warnings.length,
      infos: this.entries.length - this.errors.length - this.warnings.length,
      entries: plain,
    };
  }
}
