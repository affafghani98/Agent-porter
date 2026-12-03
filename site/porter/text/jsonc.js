// JSONC (JSON with comments and trailing commas), the format of new CrewAI projects.

/** Parse JSONC text: JSON that may contain // and /* *\/ comments and trailing commas. */
export function parseJsonc(text) {
  return JSON.parse(stripTrailingCommas(stripComments(String(text))));
}

/** Remove comments, keeping string contents (which may contain "//") untouched. */
function stripComments(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\"") {
      const end = endOfString(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        i += 1;
      }
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) {
        const line = text.slice(0, i).split("\n").length;
        throw new SyntaxError(`A /* comment that starts on line ${line} is never closed with */.`);
      }
      const stop = end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, "");
      i = stop;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Remove commas that directly precede a closing bracket or brace, outside strings. */
function stripTrailingCommas(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "\"") {
      const end = endOfString(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (c === "," && /^\s*[\]}]/.test(text.slice(i + 1))) {
      i += 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Find the index just after the string literal that starts at `start`. */
function endOfString(text, start) {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
    } else if (text[i] === "\"") {
      return i + 1;
    } else {
      i += 1;
    }
  }
  return text.length;
}
