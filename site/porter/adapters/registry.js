// The source formats Porter knows. To add one, write a SourceAdapter subclass and list it here.
import { AdkAdapter } from "./adk-adapter.js";
import { CrewAiJsoncAdapter } from "./crewai-jsonc-adapter.js";
import { CrewAiYamlAdapter } from "./crewai-yaml-adapter.js";

/** Finds the adapter for a format id, or detects one from the files. */
export class AdapterRegistry {
  // Order breaks detection ties: a crew.jsonc project may also contain YAML files.
  static ADAPTERS = [CrewAiJsoncAdapter, CrewAiYamlAdapter, AdkAdapter];

  /** Describe every format, for the page and the agent tools. */
  static formats() {
    return AdapterRegistry.ADAPTERS.map((adapter) => ({
      id: adapter.id,
      label: adapter.label,
      description: adapter.description,
    }));
  }

  /** Get the adapter class for a format id. */
  static byId(id) {
    return AdapterRegistry.ADAPTERS.find((adapter) => adapter.id === id) || null;
  }

  /** Pick the adapter that is most sure about the files. */
  static detect(files) {
    return AdapterRegistry.candidates(files)[0] || null;
  }

  /** Every adapter that recognizes the files, most sure first (ties keep ADAPTERS order). */
  static candidates(files) {
    return AdapterRegistry.ADAPTERS
      .map((adapter, order) => ({ adapter, order, score: adapter.detect(files) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map((item) => item.adapter);
  }
}
