/**
 * JSONC-safe surgical editing of the OpenCode `plugins` array.
 *
 * Only the plugins array is rewritten; every other byte of the configuration
 * document (comments, ordering, unrelated plugins, whitespace) is preserved.
 * Values are parsed for matching but never echoed by diagnostics.
 */

/** Remove comments and trailing commas for validation/parsing only. */
export function stripJsonc(text) {
  let out = "";
  let i = 0;
  let inString = false;
  let quote = "";
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) inString = false;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  // Remove trailing commas only outside strings/comments. A blind regex would
  // corrupt string values such as "weird,}" (M11 portability audit D5).
  let cleaned = "";
  let index = 0;
  let inCleanString = false;
  let cleanQuote = "";
  while (index < out.length) {
    const ch = out[index];
    if (inCleanString) {
      cleaned += ch;
      if (ch === "\\") {
        cleaned += out[index + 1] ?? "";
        index += 2;
        continue;
      }
      if (ch === cleanQuote) inCleanString = false;
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inCleanString = true;
      cleanQuote = ch;
      cleaned += ch;
      index += 1;
      continue;
    }
    if (ch === ",") {
      let look = index + 1;
      while (look < out.length && /\s/.test(out[look])) look += 1;
      if (out[look] === "}" || out[look] === "]") {
        index += 1;
        continue;
      }
    }
    cleaned += ch;
    index += 1;
  }
  return cleaned;
}

export function parseConfig(text) {
  return JSON.parse(stripJsonc(text));
}

/** Locate the plugins array body offsets, skipping strings and comments. */
export function pluginsArrayRange(text) {
  const key = /"plugins"\s*:/.exec(text);
  if (key === null) return null;
  let i = key.index + key[0].length;
  let inString = false;
  let quote = "";
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === quote) inString = false;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; i += 1; continue; }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === "[") break;
    if (ch === "{" || ch === "]") return null;
    i += 1;
  }
  if (i >= text.length) return null;
  const open = i;
  let depth = 0;
  inString = false;
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === quote) inString = false;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; i += 1; continue; }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === "[") depth += 1;
    if (ch === "]") {
      depth -= 1;
      if (depth === 0) return { open, close: i, bodyStart: open + 1, bodyEnd: i };
    }
    i += 1;
  }
  return null;
}

/**
 * Top-level array item spans. A span starts at the first non-whitespace byte,
 * including leading comments, so comments between entries remain attached to
 * an entry and are never silently discarded.
 */
function arrayItemSpans(body) {
  const spans = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let quote = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (start < 0 && !/\s/.test(ch)) start = i;
    if (inString) {
      if (ch === "\\") { i += 1; continue; }
      if (ch === quote) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inString = true; quote = ch; continue; }
    if (ch === "/" && body[i + 1] === "/") {
      while (i < body.length && body[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && body[i + 1] === "*") {
      i += 2;
      while (i < body.length && !(body[i] === "*" && body[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    if (ch === "[" || ch === "{") depth += 1;
    if (ch === "]" || ch === "}") depth -= 1;
    if (ch === "," && depth === 0) {
      if (start >= 0) spans.push({ start, end: i, raw: body.slice(start, i) });
      start = -1;
      continue;
    }
  }
  if (start >= 0) spans.push({ start, end: body.length, raw: body.slice(start) });
  return spans;
}

/** Split an array body into top-level raw items, preserving comments. */
export function splitArrayItems(body) {
  return arrayItemSpans(body).map((span) => span.raw);
}

/** Skip whitespace and JSONC comments, returning the first value index. */
function skipTrivia(text, start) {
  let i = start;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i += 1; continue; }
    if (text[i] === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

/** End index of the first JSON value at/after a position, skipping comments. */
function jsonValueEnd(text, start) {
  let i = skipTrivia(text, start);
  if (i >= text.length) return start;
  const ch = text[i];
  if (ch === '"' || ch === "'") {
    const quote = ch;
    i += 1;
    while (i < text.length) {
      if (text[i] === "\\") { i += 2; continue; }
      if (text[i] === quote) { i += 1; break; }
      i += 1;
    }
    return i;
  }
  if (ch === "{" || ch === "[") {
    let depth = 0;
    let inString = false;
    let stringQuote = "";
    for (; i < text.length; i += 1) {
      const c = text[i];
      if (inString) {
        if (c === "\\") { i += 1; continue; }
        if (c === stringQuote) inString = false;
        continue;
      }
      if (c === '"' || c === "'") { inString = true; stringQuote = c; continue; }
      if (c === "{" || c === "[") depth += 1;
      if (c === "}" || c === "]") {
        depth -= 1;
        if (depth === 0) { i += 1; break; }
      }
    }
    return i;
  }
  while (i < text.length && !/[\s,}\]]/.test(text[i])) i += 1;
  return i;
}

/** Index of a separator comma after a value, or -1 when absent. */
function separatorAfter(text, from) {
  let i = from;
  while (i < text.length) {
    if (/\s/.test(text[i])) { i += 1; continue; }
    if (text[i] === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    return text[i] === "," ? i : -1;
  }
  return -1;
}

function itemValue(raw) {
  try {
    return JSON.parse(stripJsonc(raw.trim().replace(/,$/, "")));
  } catch {
    return null;
  }
}

export function registrationValue(entry) {
  if (typeof entry === "string") return entry;
  if (entry !== null && typeof entry === "object" && typeof entry.package === "string") return entry.package;
  return null;
}

export function registrationEntries(text) {
  const range = pluginsArrayRange(text);
  if (range === null) return [];
  const body = text.slice(range.bodyStart, range.bodyEnd);
  return splitArrayItems(body)
    .map((raw) => ({ raw, value: itemValue(raw) }))
    // A trailing comment after a comma has no JSON value; ignore it so
    // comment-only spans are not mistaken for registrations.
    .filter((item) => item.value !== null)
    .map((item) => ({ ...item, path: registrationValue(item.value) }));
}

/** Add an absolute registration; returns { text, changed }. */
export function addRegistration(text, absolutePath) {
  const range = pluginsArrayRange(text);
  if (range === null) throw new Error("No plugins array in configuration");
  const entries = registrationEntries(text);
  if (entries.some((entry) => entry.path === absolutePath)) return { text, changed: false };
  const body = text.slice(range.bodyStart, range.bodyEnd);
  const lineBreak = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^\s*\n(\s*)/.exec(body)?.[1] ?? "    ";
  const serialized = JSON.stringify(absolutePath);
  let nextBody;
  const spans = arrayItemSpans(body);
  if (spans.length === 0) {
    nextBody = `${lineBreak}${indent}${serialized}${lineBreak}${indent.slice(0, Math.max(0, indent.length - 2))}`;
  } else {
    // A trailing comment-only span has no JSON value; anchor on the last span
    // that actually contains one.
    const valueSpans = spans.filter((span) => itemValue(span.raw) !== null);
    if (valueSpans.length === 0) {
      nextBody = `${body}${lineBreak}${indent}${serialized}`;
    } else {
      const last = valueSpans[valueSpans.length - 1];
      const valueEnd = jsonValueEnd(body, last.start);
      const comma = separatorAfter(body, valueEnd);
      // Insert after the last value and its separator (if any), leaving
      // trailing comments attached to the entry they were written for.
      let withSeparator = body;
      let insertAt = body[last.end] === "," ? last.end + 1 : last.end;
      if (comma < 0) {
        withSeparator = `${body.slice(0, valueEnd)},${body.slice(valueEnd)}`;
        insertAt += 1;
      }
      nextBody = `${withSeparator.slice(0, insertAt)}${lineBreak}${indent}${serialized}${withSeparator.slice(insertAt)}`;
    }
  }
  return {
    text: text.slice(0, range.bodyStart) + nextBody + text.slice(range.bodyEnd),
    changed: true,
  };
}

/** Remove registrations matching an absolute path; returns { text, changed }. */
export function removeRegistration(text, absolutePath) {
  const range = pluginsArrayRange(text);
  if (range === null) return { text, changed: false };
  const body = text.slice(range.bodyStart, range.bodyEnd);
  const spans = arrayItemSpans(body);
  const removals = spans
    .filter((span) => registrationValue(itemValue(span.raw)) === absolutePath)
    .map((span) => {
      const valueEnd = jsonValueEnd(body, span.start);
      const separator = separatorAfter(body, valueEnd);
      // Remove only the value and its separator. Leading and trailing comment
      // blocks are left in place so unrelated annotations survive uninstall.
      const end = separator >= 0 && separator <= span.end ? separator + 1 : valueEnd;
      return { start: skipTrivia(body, span.start), end };
    });
  if (removals.length === 0) return { text, changed: false };
  // Splice only the removed spans: every byte belonging to kept entries,
  // comments and surrounding structure is left untouched.
  let nextBody = body;
  for (const removal of removals.slice().sort((a, b) => b.start - a.start)) {
    nextBody = nextBody.slice(0, removal.start) + nextBody.slice(removal.end);
  }
  return {
    text: text.slice(0, range.bodyStart) + nextBody + text.slice(range.bodyEnd),
    changed: true,
  };
}
