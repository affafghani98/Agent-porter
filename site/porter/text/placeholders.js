// The runtime leaves unknown {name} placeholders as literal text, so they become [name]
// and the agent is told those values come from its request.

/** The line added to an agent's instructions when it had placeholders. */
export const BRACKET_NOTE = "Values written in square brackets, such as [topic], are given in the request. If one is missing, say which one you need.";

/** Rewrite {name}, {name?} and {app:name} placeholders to [name]. */
export function bracketPlaceholders(text) {
  const names = [];
  // Not ${name} (shell or template syntax) and not {{name}} (escaped braces in Python
  // format strings): those are literal text in the source, not placeholders.
  const rewritten = String(text ?? "").replace(
    /(?<![$\{])\{\s*(?:(?:app|user|temp|artifact)[:.])?([A-Za-z_][A-Za-z0-9_]*)\??\s*\}(?!\})/g,
    (match, name) => {
      if (!names.includes(name)) {
        names.push(name);
      }
      return `[${name}]`;
    },
  );
  return { text: rewritten, names: names };
}
