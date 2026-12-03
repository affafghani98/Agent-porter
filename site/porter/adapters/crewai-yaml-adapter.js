// CrewAI classic projects: config/agents.yaml and config/tasks.yaml.
import { SourceAdapter, isObject } from "./source-adapter.js";
import { CrewBuilder, CrewSpec } from "./crew-builder.js";

/** Converts a classic CrewAI project (crewai create crew --classic). */
export class CrewAiYamlAdapter extends SourceAdapter {
  static id = "crewai-yaml";
  static label = "CrewAI (agents.yaml + tasks.yaml)";
  static description = "A classic CrewAI project's config/agents.yaml and config/tasks.yaml.";

  static detect(files) {
    const agents = files.named("agents.yaml", "agents.yml");
    const tasks = files.named("tasks.yaml", "tasks.yml");
    if (agents.length && tasks.length) {
      return 1;
    }
    for (const file of files.withExtension("yaml", "yml")) {
      const value = SourceAdapter.quietYaml(file);
      if (isObject(value) && Object.values(value).some((v) => isObject(v) && "role" in v && "goal" in v)) {
        return 0.6;
      }
    }
    return 0;
  }

  convert() {
    const agentsFile = this.files.named("agents.yaml", "agents.yml")[0] || this.findByShape((v) => "role" in v);
    const tasksFile = this.files.named("tasks.yaml", "tasks.yml")[0] || this.findByShape((v) => "expected_output" in v);
    if (!agentsFile || !tasksFile) {
      this.report.error("crew-missing-file", `Need both agents.yaml and tasks.yaml (found ${agentsFile ? agentsFile.path : "no agents file"} and ${tasksFile ? tasksFile.path : "no tasks file"}).`, {
        fix: "Add both files from your project's config folder.",
      });
      return null;
    }
    const agents = this.readYamlEntries(agentsFile);
    const tasks = this.readYamlEntries(tasksFile);
    for (const [entries, file] of [[agents, agentsFile], [tasks, tasksFile]]) {
      if (entries === null || (Array.isArray(entries) && !entries.length)) {
        this.report.error("crew-shape", `${file.path} must be a map of names to settings, such as "researcher:" followed by its role, goal and backstory.`, { source: file.path });
      }
    }
    if (!Array.isArray(agents) || !Array.isArray(tasks) || this.report.hasErrors) {
      return null;
    }
    this.report.info("crew-yaml-process", "Classic YAML does not say the process; Porter used sequential (CrewAI's default). Pass --process hierarchical if crew.py says otherwise.");
    return new CrewBuilder(this).build(new CrewSpec({
      name: CrewAiYamlAdapter.crewName(agentsFile.path),
      sourceFormat: CrewAiYamlAdapter.id,
      agents: agents.map(([key, config]) => ({ key, config, source: agentsFile.path })),
      tasks: tasks.map(([key, config]) => ({ key, config, source: tasksFile.path })),
      source: tasksFile.path,
    }));
  }

  /** Find a YAML file whose entries have a given shape, for projects with other file names. */
  findByShape(test) {
    return this.files.withExtension("yaml", "yml").find((file) => {
      const value = SourceAdapter.quietYaml(file);
      return isObject(value) && Object.values(value).some((v) => isObject(v) && test(v));
    });
  }

  /** The crew name from the project folder: src/<crew>/config/agents.yaml -> <crew>. */
  static crewName(path) {
    const folders = path.split("/").slice(0, -1).filter((part) => !["config", "src", "."].includes(part));
    return folders.pop() || "crew";
  }
}
