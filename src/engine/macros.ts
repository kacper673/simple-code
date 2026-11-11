/**
 * Macro expansion.
 *
 * Replaces uses of simple `#define` macros by their definition so the reader does not
 * have to look the macro up. Every replacement stays on one line, so the line count of
 * the file does not change.
 *
 * Left alone on purpose:
 *  - named constants (`#define MAX 100`): the name says more than the number;
 *  - macros that use `#`, `##` or variadic arguments, or whose body is long;
 *  - macros that are redefined or `#undef`ed in the same file;
 *  - uses whose argument list spans several lines.
 */
import { addNote, type MacroDef, type Notes } from "./options";

const MAX_BODY = 240;
const MAX_DEPTH = 8;
const CONSTANT_WORDS = new Set(["true", "false", "nullptr", "NULL", "sizeof"]);

interface Token {
  kind: "ident" | "other" | "directive";
  start: number;
  end: number;
}

/**
 * Splits C++ text into identifiers and everything else. Comments, string and character
 * literals, numbers and (when `directives` is set) preprocessor lines are "other".
 */
function* scan(text: string, directives: boolean): Generator<Token> {
  const n = text.length;
  let i = 0;
  let lineStart = true;
  while (i < n) {
    const ch = text[i];
    const start = i;
    if (ch === "\n") {
      lineStart = true;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "#" && lineStart && directives) {
      while (i < n && text[i] !== "\n") {
        if (text[i] === "\\" && (text[i + 1] === "\n" || (text[i + 1] === "\r" && text[i + 2] === "\n"))) i += text[i + 1] === "\r" ? 3 : 2;
        else if (text.startsWith("/*", i)) {
          const close = text.indexOf("*/", i + 2);
          i = close === -1 ? n : close + 2;
        } else i++;
      }
      yield { kind: "directive", start, end: i };
      continue;
    }
    lineStart = false;
    if (text.startsWith("//", i)) {
      while (i < n && text[i] !== "\n") i++;
    } else if (text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? n : close + 2;
    } else if (ch === '"' || ch === "'") {
      i++;
      while (i < n && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i = Math.min(i + 1, n);
    } else if (/[0-9]/.test(ch)) {
      while (i < n && /[\w.']/.test(text[i])) i++;
    } else if (/[A-Za-z_]/.test(ch)) {
      while (i < n && /\w/.test(text[i])) i++;
      const raw = /^(u8|u|U|L)?R$/.exec(text.slice(start, i));
      if (raw && text[i] === '"') {
        // R"delim( ... )delim"
        const open = text.indexOf("(", i);
        const close = open === -1 ? -1 : text.indexOf(`)${text.slice(i + 1, open)}"`, open);
        i = close === -1 ? n : close + (open - i) + 1;
        continue;
      }
      if (text[i] === '"' || text[i] === "'") continue; // literal prefix such as u8"..."
      yield { kind: "ident", start, end: i };
      continue;
    } else {
      i++;
    }
    yield { kind: "other", start, end: i };
  }
}

/** True for `#define` bodies that are a value, such as `100`, `"name"` or `(WIDTH * 2)`. */
export function isConstantBody(body: string): boolean {
  const text = body.trim();
  if (!text || /[;{}\[\]=,]/.test(text.replace(/"(\\.|[^"\\])*"|'(\\.|[^'\\])*'/g, ""))) return false;
  for (const t of scan(text, false)) {
    if (t.kind !== "ident") continue;
    const word = text.slice(t.start, t.end);
    if (word !== "sizeof" && /^\s*\(/.test(text.slice(t.end))) return false; // a call to another macro
    if (!CONSTANT_WORDS.has(word) && !/^[A-Z_][A-Z0-9_]*$/.test(word)) return false;
  }
  return true;
}

interface FoundDefine {
  def: MacroDef;
  /** Offset just after the directive: the macro exists from here on. */
  end: number;
}

function findDefines(source: string): { defines: FoundDefine[]; unstable: Set<string> } {
  const defines: FoundDefine[] = [];
  const unstable = new Set<string>();
  const seen = new Map<string, string>();
  for (const t of scan(source, true)) {
    if (t.kind !== "directive") continue;
    const line = source
      .slice(t.start, t.end)
      .replace(/\\\r?\n/g, " ")
      .replace(/\/\*.*?\*\//g, " ")
      .replace(/\/\/.*$/, "");
    const undef = /^#\s*undef\s+(\w+)/.exec(line);
    if (undef) {
      unstable.add(undef[1]);
      continue;
    }
    const m = /^#\s*define\s+([A-Za-z_]\w*)(\(([^)]*)\))?(.*)$/.exec(line);
    if (!m) continue;
    const body = m[4].replace(/\s+/g, " ").trim();
    const params = m[2] === undefined ? undefined : m[3].split(",").map((p) => p.trim()).filter(Boolean);
    const signature = `${params ? params.join(",") : "-"}|${body}`;
    if (seen.has(m[1]) && seen.get(m[1]) !== signature) unstable.add(m[1]);
    seen.set(m[1], signature);
    defines.push({ def: { name: m[1], params, body }, end: t.end });
  }
  return { defines, unstable };
}

/** The `#define`s of a file that are safe to describe to another file (no redefinitions). */
export function parseDefines(source: string): MacroDef[] {
  const { defines, unstable } = findDefines(source);
  const out = new Map<string, MacroDef>();
  for (const d of defines) if (!unstable.has(d.def.name)) out.set(d.def.name, d.def);
  return [...out.values()];
}

/** Why a macro is not expanded, or "" when it can be. */
function opaqueReason(def: MacroDef): string {
  if (def.body.includes("#")) return "uses # or ##";
  if (def.params?.some((p) => p.includes("...")) || /\b__VA_(ARGS|OPT)__\b/.test(def.body)) return "is variadic";
  if (def.body.length > MAX_BODY) return "is long";
  if (new RegExp(`\\b${def.name}\\b`).test(def.body)) return "refers to itself";
  return "";
}

export interface Expansion {
  text: string;
  /** Zero-based lines with a macro use that was left as written. */
  skippedLines: number[];
  /** Names of the macros that were replaced at least once. */
  expanded: Set<string>;
  /** Names of the macros that had a use left as written. */
  skippedNames: Set<string>;
  /** Which macros were expanded on each line. */
  notes: Notes;
}

interface Entry {
  def: MacroDef;
  from: number;
  opaque: boolean;
}

function substitute(def: MacroDef, args: string[]): string {
  let out = "";
  let pos = 0;
  const body = def.body;
  for (const t of scan(body, false)) {
    if (t.kind !== "ident") continue;
    const index = def.params!.indexOf(body.slice(t.start, t.end));
    if (index === -1) continue;
    out += body.slice(pos, t.start) + args[index];
    pos = t.end;
  }
  return out + body.slice(pos);
}

/** `do { a; b; } while (0)` is only there to make a macro behave like one statement. */
function unwrapDoWhile(text: string): string {
  const m = /^do\s*\{(.*)\}\s*while\s*\(\s*(0|false)\s*\)$/s.exec(text.trim());
  if (!m) return text;
  const inner = m[1].trim();
  // A single statement needs no braces; the ";" after the macro call ends it.
  if (/^[^;{}]*;$/.test(inner)) return inner.slice(0, -1).trim();
  return `{ ${inner} }`;
}

/**
 * Expands macro uses in `source`. `external` are macros from included headers; the
 * file's own `#define`s are found here and apply from their definition onwards.
 */
export function expandMacros(source: string, external: MacroDef[] = []): Expansion {
  const table = new Map<string, Entry>();
  const { defines, unstable } = findDefines(source);
  for (const def of external) table.set(def.name, { def, from: 0, opaque: opaqueReason(def) !== "" });
  for (const d of defines) table.set(d.def.name, { def: d.def, from: d.end, opaque: opaqueReason(d.def) !== "" });
  for (const name of unstable) table.delete(name);
  for (const [name, e] of table) if (!e.def.params && isConstantBody(e.def.body)) table.delete(name);

  const skipped = new Set<number>();
  const expanded = new Set<string>();
  const skippedNames = new Set<string>();
  const notes: Notes = new Map();
  if (table.size === 0) return { text: source, skippedLines: [], expanded, skippedNames, notes };

  let topLine = 0; // line of the outermost macro use being expanded
  const expand = (text: string, base: number, active: string[], top: boolean): string => {
    let out = "";
    let pos = 0;
    // Line numbers are only meaningful for the file itself, not for a macro body being rescanned.
    let line = 0;
    let lineAt = 0;
    const lineOf = (offset: number) => {
      for (; lineAt < offset; lineAt++) if (text[lineAt] === "\n") line++;
      return line;
    };
    for (const t of scan(text, top)) {
      if (t.kind !== "ident" || t.start < pos) continue;
      const name = text.slice(t.start, t.end);
      const entry = table.get(name);
      if (!entry || active.includes(name) || base + t.start < entry.from) continue;
      if (top) topLine = lineOf(t.start);
      const giveUp = () => {
        skipped.add(topLine);
        skippedNames.add(name);
      };
      let end = t.end;
      let replacement: string;
      if (entry.def.params) {
        let i = t.end;
        while (text[i] === " " || text[i] === "\t") i++;
        if (text[i] !== "(") continue; // the name used without arguments is not a macro call
        const args: string[] = [];
        let depth = 0;
        let cur = "";
        let closed = false;
        for (i++; i < text.length; i++) {
          const ch = text[i];
          if (ch === "\n") break;
          if (ch === '"' || ch === "'") {
            const startQuote = i;
            i++;
            while (i < text.length && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
            cur += text.slice(startQuote, i + 1);
            continue;
          }
          if (ch === ")" && depth === 0) {
            closed = true;
            break;
          }
          if (ch === "(" || ch === "[" || ch === "{") depth++;
          else if (ch === ")" || ch === "]" || ch === "}") depth--;
          if (ch === "," && depth === 0) {
            args.push(cur.trim());
            cur = "";
          } else cur += ch;
        }
        if (!closed) {
          giveUp();
          continue;
        }
        if (cur.trim() || args.length) args.push(cur.trim());
        if (entry.opaque || args.length !== entry.def.params.length) {
          giveUp();
          continue;
        }
        end = i + 1;
        replacement = substitute(entry.def, args);
      } else {
        if (entry.opaque) {
          giveUp();
          continue;
        }
        replacement = entry.def.body;
      }
      if (active.length < MAX_DEPTH) replacement = expand(replacement, Number.MAX_SAFE_INTEGER, [...active, name], false);
      expanded.add(name);
      addNote(notes, topLine, `expanded macro ${name}`);
      replacement = unwrapDoWhile(replacement);
      out += text.slice(pos, t.start) + replacement;
      pos = end;
      // A macro that expands to nothing must not leave two spaces behind.
      if (replacement.trim() === "" && /(^|[ \t\n])$/.test(out)) while (text[pos] === " " || text[pos] === "\t") pos++;
    }
    return out + text.slice(pos);
  };

  const text = expand(source, 0, [], true);
  return { text, skippedLines: [...skipped].sort((a, b) => a - b), expanded, skippedNames, notes };
}
