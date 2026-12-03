// Boots the browser runtime on the converted network the preview worker serves.
const status = document.getElementById("preview-status");
const id = location.hash.slice(1);

if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || !navigator.serviceWorker?.controller) {
  status.textContent = "This preview has expired. Close it and press Try it live again on Agent Porter's page.";
} else {
  try {
    const { boot } = await import("../runtime/index.js");
    const booted = await boot("#agent-app", {
      originUrl: new URL(`data/${id}/`, location.href).href,
      sandboxWorkerUrl: new URL("../runtime/sandbox-worker.js", location.href).href,
    });
    const needsKey = !booted.engine.mockLLM && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
    status.textContent = needsKey
      ? "Preview ready. To chat, add an AI key in AI model settings below."
      : "Preview ready. Say hello to your agents.";
  } catch (error) {
    status.textContent = "The preview could not start. Close it and press Try it live again.";
    console.error("Preview startup failed", error);
  }
}
