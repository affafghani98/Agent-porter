// CrewAI JSONC projects (the current default of `crewai create crew`): crew.jsonc with the
// tasks, plus agents/<name>.jsonc for each agent.
import { SourceAdapter, isObject, text } from "./source-adapter.js";
import { CrewBuilder, CrewSpec } from "./crew-builder.js";

/** Converts a JSONC CrewAI project. */
export class CrewAiJsoncAdapter extends SourceAdapter {
  static id = "crewai-jsonc";
  static label = "CrewAI (crew.jsonc)";
  static description = "crew.jsonc and the agents/<name>.jsonc files it lists.";

  static detect(files) {
    return files.named("crew.jsonc", "crew.json").length ? 1 : 0;
  }

  convert() {
    const crewFile = this.files.named("crew.jsonc", "crew.json")[0];
    const crew = crewFile ? this.readJsonc(crewFile) : undefined;
    if (!isObject(crew)) {
      if (crewFile && crew !== undefined) {
        this.report.error("crew-shape", "crew.jsonc must be an object.", { source: crewFile.path });
      }
      return null;
    }
    return new CrewBuilder(this).build(new CrewSpec({
      name: text(crew.name) || "crew",
      sourceFormat: CrewAiJsoncAdapter.id,
      process: text(crew.process) || "sequential",
      inputs: isObject(crew.inputs) ? crew.inputs : {},
      agents: this.readAgents(crew, crewFile),
      tasks: this.taskEntries(crew.tasks, crewFile.path),
      source: crewFile.path,
    }));
  }

  /** Read the agents crew.jsonc lists, from agents/<name>.jsonc or inline objects. */
  readAgents(crew, crewFile) {
    const entries = [];
    for (const item of Array.isArray(crew.agents) ? crew.agents : []) {
      if (isObject(item)) {
        entries.push({ key: text(item.name) || `agent_${entries.length + 1}`, config: item, source: crewFile.path });
        continue;
      }
      const key = text(item);
      const file = this.files.get(this.files.resolve(crewFile.path, `agents/${key}.jsonc`))
        || this.files.named(`${key}.jsonc`.toLowerCase(), `${key}.json`.toLowerCase())[0];
      if (!file) {
        this.report.error("crew-missing-file", `crew.jsonc lists agent "${key}", but agents/${key}.jsonc is not among the input files.`, {
          source: crewFile.path,
          fix: "Add the agents folder next to crew.jsonc.",
        });
        continue;
      }
      const config = this.readJsonc(file);
      if (isObject(config)) {
        entries.push({ key: key, config: config, source: file.path });
      }
    }
    if (crew.manager_agent) {
      this.report.info("crew-manager-agent", "crew.jsonc names a manager_agent; Porter's coordinator plays that part.", { source: crewFile.path });
    }
    return entries;
  }

  /** Task entries from an array of task objects (with "name") or a map of name to task. */
  taskEntries(tasks, source) {
    if (Array.isArray(tasks)) {
      return tasks.filter(isObject).map((task, i) => ({ key: text(task.name) || `task_${i + 1}`, config: task, source }));
    }
    if (isObject(tasks)) {
      // JSON objects put number-like keys first, so their file order is already lost.
      if (Object.keys(tasks).some((key) => /^\d+$/.test(key))) {
        this.report.warning("crew-task-order", "Some task names are numbers, so their order in crew.jsonc cannot be kept; numbered tasks run first, lowest first.", {
          source: source,
          fix: "Write tasks as an array of objects with a \"name\", or give them names that are not numbers.",
        });
      }
      return Object.entries(tasks).map(([key, config]) => ({ key, config, source }));
    }
    return [];
  }
}
