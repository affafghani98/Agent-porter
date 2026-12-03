// Name helpers. Network and agent names end up in URLs (a peer network URL ends with the
// network name) and in HOCON keys, so they are kept to lowercase snake_case identifiers.

/** Turn any label into a snake_case identifier that starts with a letter. */
export function toIdentifier(text, fallback = "agent") {
  const words = String(text ?? "")
    // "Café" -> "Cafe": keep the letter, drop the accent.
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!words) {
    return fallback;
  }
  return /^[a-z]/.test(words) ? words : `${fallback}_${words}`;
}

/** Hands out identifiers that are unique within one network. */
export class UniqueNames {
  constructor() {
    this.taken = new Set();
  }

  /** Reserve a name, adding a numeric suffix when it is already taken. */
  reserve(wanted, fallback = "agent") {
    const base = toIdentifier(wanted, fallback);
    let name = base;
    for (let n = 2; this.taken.has(name); n += 1) {
      name = `${base}_${n}`;
    }
    this.taken.add(name);
    return name;
  }
}
