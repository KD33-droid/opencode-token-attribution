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

/** Split an array body into top-level raw items, preserving comments. */
export function splitArrayItems(body) {
  const items = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let quote = "";
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (start < 0 && !/\s/.test(ch)
      && !(ch === "/" && (body[i + 1] === "/" || body[i + 1] === "*"))) start = i;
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
      if (start >= 0) items.push(body.slice(start, i));
      start = -1;
      continue;
    }
  }
  if (start >= 0) items.push(body.slice(start));
  return items;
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
  if (body.trim().length === 0) {
    nextBody = `${lineBreak}${indent}${serialized}${lineBreak}${indent.slice(0, Math.max(0, indent.length - 2))}`;
  } else {
    const trailing = /\s*$/.exec(body)[0];
    const withoutTrailing = body.slice(0, body.length - trailing.length);
    nextBody = `${withoutTrailing},${lineBreak}${indent}${serialized}${trailing}`;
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
  const entries = registrationEntries(text);
  const keep = entries.filter((entry) => entry.path !== absolutePath);
  if (keep.length === entries.length) return { text, changed: false };
  const body = text.slice(range.bodyStart, range.bodyEnd);
  const lineBreak = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^\s*\n(\s*)/.exec(body)?.[1] ?? "    ";
  const nextBody = keep.length === 0
    ? `${lineBreak}${indent.slice(0, Math.max(0, indent.length - 2))}`
    : `${lineBreak}${keep.map((entry) => `${indent}${entry.raw.trim()}`).join(`,${lineBreak}`)}${lineBreak}${indent.slice(0, Math.max(0, indent.length - 2))}`;
  return {
    text: text.slice(0, range.bodyStart) + nextBody + text.slice(range.bodyEnd),
    changed: true,
  };
}
