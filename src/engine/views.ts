/**
 * Helpers for presenting a rendered view: its structure (for the outline and
 * breadcrumbs), the part that belongs to a range of source lines, and export text.
 */
import type { Rendered } from "./level2";
import { parse, type Node } from "./parser";

export type SymbolKind = "class" | "function" | "constructor" | "field" | "enum" | "constant" | "type" | "operator";

export interface PseudoSymbol {
  name: string;
  kind: SymbolKind;
  /** Rest of the heading line, such as the parameter list. */
  detail: string;
  /** Zero-based line of the heading. */
  line: number;
  /** Last line that belongs to the symbol. */
  endLine: number;
  children: PseudoSymbol[];
}

const HEADING =
  /^(\s*)(function|constructor|destructor|operator|class|record|union|enum|type|constant|field|concept)\s+([^\s(:=]+(?:\s*\(\))?)(.*)$/;
const KINDS = new Map<string, SymbolKind>([
  ["function", "function"], ["constructor", "constructor"], ["destructor", "constructor"], ["operator", "operator"],
  ["class", "class"], ["record", "class"], ["union", "class"], ["enum", "enum"], ["type", "type"],
  ["constant", "constant"], ["field", "field"], ["concept", "type"],
]);

/** The declarations in pseudocode text, nested by indentation. */
export function pseudoSymbols(text: string): PseudoSymbol[] {
  const lines = text.split("\n");
  const roots: PseudoSymbol[] = [];
  const open: { indent: number; symbol: PseudoSymbol }[] = [];
  let lastContent = -1;
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    const indent = /^\s*/.exec(raw)![0].length;
    // A line that is not indented deeper ends every symbol at that depth or below.
    while (open.length && open[open.length - 1].indent >= indent) open.pop()!.symbol.endLine = lastContent;
    lastContent = i;
    const op = /^(\s*)(operator)\s+(\(\)|\[\]|[^\s(]+)(.*)$/.exec(raw);
    const m = op ?? HEADING.exec(raw);
    if (!m) return;
    const isOperator = op !== null;
    const symbol: PseudoSymbol = {
      name: m[2] === "destructor" ? `~${m[3].replace(/\(\)$/, "")}` : isOperator ? `operator ${m[3]}` : m[3].replace(/\(\)$/, ""),
      kind: KINDS.get(m[2]) ?? "function",
      detail: ((isOperator || !m[3].endsWith("()") ? "" : "()") + m[4]).replace(/:$/, "").replace(/^:\s*/, "").trim(),
      line: i,
      endLine: i,
      children: [],
    };
    (open.length ? open[open.length - 1].symbol.children : roots).push(symbol);
    open.push({ indent, symbol });
  });
  for (const o of open) o.symbol.endLine = lastContent;
  return roots;
}

/** Source lines of the function or type definition around `line`, or undefined when there is none. */
export function enclosingDefinition(source: string, line: number): { startLine: number; endLine: number } | undefined {
  const tree = parse(source.replace(/\r\n/g, "\n"));
  try {
    const wanted = new Set(["function_definition", "class_specifier", "struct_specifier", "union_specifier", "enum_specifier"]);
    let best: Node | undefined;
    const visit = (n: Node) => {
      if (n.startPosition.row > line || n.endPosition.row < line) return;
      if (wanted.has(n.type) && (n.type === "function_definition" || n.childForFieldName("body"))) best = n; // deeper matches replace outer ones
      for (const c of n.namedChildren as Node[]) visit(c);
    };
    visit(tree.rootNode);
    if (!best) return undefined;
    let top: Node = best;
    // Keep "template <...>" with the definition it belongs to.
    while (top.parent?.type === "template_declaration") top = top.parent;
    return { startLine: top.startPosition.row, endLine: (best as Node).endPosition.row };
  } finally {
    tree.delete();
  }
}

/** The part of a rendered view that came from source lines `startLine..endLine`, with common indentation removed. */
export function extractLines(rendered: Rendered, startLine: number, endLine: number): Rendered {
  const all = rendered.text.split("\n");
  const picked: number[] = [];
  all.forEach((_, i) => {
    const src = rendered.lineMap[i];
    if (src !== undefined && src >= startLine && src <= endLine) picked.push(i);
  });
  while (picked.length && !all[picked[0]].trim()) picked.shift();
  while (picked.length && !all[picked[picked.length - 1]].trim()) picked.pop();
  const indent = Math.min(...picked.filter((i) => all[i].trim()).map((i) => /^[ \t]*/.exec(all[i])![0].length));
  const cut = Number.isFinite(indent) ? indent : 0;
  const position = new Map(picked.map((i, at) => [i, at]));
  return {
    text: picked.map((i) => all[i].slice(cut)).join("\n") + "\n",
    lineMap: picked.map((i) => rendered.lineMap[i]),
    fallbackLines: rendered.fallbackLines.flatMap((i) => (position.has(i) ? [position.get(i)!] : [])),
    notes: Object.fromEntries(Object.entries(rendered.notes).flatMap(([i, n]) => (position.has(Number(i)) ? [[position.get(Number(i))!, n]] : []))),
  };
}

function fence(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(longest + 1);
}

export interface MarkdownOptions {
  /** File name shown in the heading. */
  title: string;
  /** Name of the level, such as "Pseudocode". */
  levelName: string;
  /** Language of the simplified text for the code fence: "cpp" or "text". */
  language: string;
  /** Original source; when given it is added below the simplified text. */
  original?: string;
}

/** The simplified text as a Markdown document, for reviews and teaching notes. */
export function toMarkdown(simplified: string, options: MarkdownOptions): string {
  const block = (text: string, language: string) => {
    const f = fence(text);
    return `${f}${language}\n${text.replace(/\n+$/, "")}\n${f}\n`;
  };
  let out = `# ${options.title}\n\n## ${options.levelName}\n\n${block(simplified, options.language)}`;
  if (options.original !== undefined) out += `\n## Original\n\n${block(options.original, "cpp")}`;
  return out;
}
