// Sample projects the page and the assistant can load.

export const EXAMPLES = [
  {
    id: "adk-trip-planner",
    label: "Google ADK: trip planner (root agent, sequential workflow, AgentTool)",
    title: "Trip planner",
    framework: "Google ADK",
    blurb: "A root agent, a two-step workflow and a helper called as a tool.",
    format: "adk",
    folder: "adk/trip_planner",
    files: ["root_agent.yaml", "itinerary_pipeline.yaml", "draft_writer.yaml", "reviewer.yaml", "budget_helper.yaml"],
  },
  {
    id: "crewai-research-crew",
    label: "CrewAI YAML: research crew (two agents, two tasks, {topic} input)",
    title: "Research crew",
    framework: "CrewAI · YAML",
    blurb: "A researcher and a writer that turn any topic into a briefing.",
    format: "crewai-yaml",
    folder: "crewai/research_crew",
    files: ["config/agents.yaml", "config/tasks.yaml"],
  },
  {
    id: "crewai-support-crew",
    label: "CrewAI JSONC: support crew (crew.jsonc with agents/*.jsonc)",
    title: "Support crew",
    framework: "CrewAI · JSONC",
    blurb: "Triage a customer message, then draft a friendly reply.",
    format: "crewai-jsonc",
    folder: "crewai-jsonc/support_crew",
    files: ["crew.jsonc", "agents/triager.jsonc", "agents/reply_writer.jsonc"],
  },
];
