// Mounts the assistant and keeps keyboard focus in the chat around consent cards.

/** Boots the browser runtime in the page's assistant section. */
export class AssistantMount {
  static GREETING = "I can load an example, convert your ADK or CrewAI config files, explain what did not carry over, and check a network definition.";

  /** Boot the runtime and report the result in the status line. */
  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
      const needsKey = !booted.engine.mockLLM
        && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey
        ? "The assistant needs your AI provider key. Add it in AI model settings below. The converter above works without one."
        : "Assistant connected to this page.";
      if (!needsKey) {
        const first = document.querySelector("#ns-msgs .ns-msg.bot");
        if (first) {
          first.textContent = AssistantMount.GREETING;
        }
      }
      return booted.engine;
    } catch (error) {
      // The converter must keep working without the assistant.
      status.textContent = "The assistant could not load. The converter above still works.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Show the runtime's consent card, focus it for keyboard and screen-reader users, then
   * put focus back in the chat.
   */
  static async consent(info) {
    const answer = AssistantMount.defaultConsent(info);
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const title = cards.length ? cards[cards.length - 1].querySelector(".ns-consent-title") : null;
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
    const decision = await answer;
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
    return decision;
  }
}

if (typeof window !== "undefined") {
  await AssistantMount.start();
}
