/**
 * Level 1+ — "idioms".
 *
 * Still C++, but library idioms are rewritten as the plain code they stand for:
 *  - iterator and index loops become range-for loops;
 *  - `for_each`, `any_of`, `all_of`, `none_of`, `count_if`, `find_if`, `transform`
 *    with a lambda become ordinary loops;
 *  - structured bindings of pairs and tuples become one variable per line.
 *
 * Runs on decluttered text. A rewrite is only made when its shape is recognised
 * exactly; everything else is left as it was. Lines can be added or merged, so the
 * result carries a line map back to the input.
 */
import { addNote, type Notes, type ProjectContext, type RuleOptions } from "./options";
import { parse, walk, type Node } from "./parser";

interface Edit {
  start: number;
  end: number;
  text: string;
  /** What the rewrite does, set on the first edit of a rewrite. */
  label?: string;
}

export interface IdiomResult {
  text: string;
  /** lineMap[i] = zero-based input line that output line i came from. */
  lineMap: number[];
  /** What was rewritten, by input line. */
  notes: Notes;
}

const MAX_PASSES = 4;
const PAIR_METHODS = new Set(["insert", "emplace", "try_emplace", "insert_or_assign"]);

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const named = (n: Node | null | undefined) => (n ? (n.namedChildren as Node[]).filter((c) => c.type !== "comment") : []);

function baseName(n: Node | null): string {
  if (!n) return "";
  if (n.type === "qualified_identifier" || n.type === "template_function") return baseName(n.childForFieldName("name"));
  return n.text;
}

/** `v.begin()` -> { object: "v", method: "begin" }; `begin(v)` likewise. */
function rangeEnd(n: Node | null | undefined): { object: string; method: string } | null {
  if (!n || n.type !== "call_expression") return null;
  const fn = n.childForFieldName("function");
  const args = named(n.childForFieldName("arguments"));
  if (!fn) return null;
  if (fn.type === "field_expression" && args.length === 0) {
    const obj = fn.childForFieldName("argument");
    const field = fn.childForFieldName("field");
    return obj && field ? { object: obj.text, method: field.text } : null;
  }
  if ((fn.type === "identifier" || fn.type === "qualified_identifier") && args.length === 1) {
    return { object: args[0].text, method: baseName(fn) };
  }
  return null;
}

function negate(cond: string): string {
  if (/^!\w[\w.]*(\([^()]*\))?$/.test(cond)) return cond.slice(1);
  return /^\w[\w.]*(\([^()]*\))?$/.test(cond) ? `!${cond}` : `!(${cond})`;
}

class Rewriter {
  private groups: Edit[][] = [];

  private add(label: string, edits: Edit[]): void {
    edits[0].label = label;
    this.groups.push(edits);
  }
  private readonly unit: string;

  constructor(
    private readonly src: string,
    private readonly rules: RuleOptions,
    private readonly ctx: ProjectContext,
    /** Leave calls whose result is an iterator alone (pseudocode reads better with the call). */
    private readonly keepIterators: boolean,
  ) {
    this.unit = /\n(\t| {2,8})\S/.exec(src)?.[1] ?? "    ";
  }

  collect(root: Node): Edit[] {
    walk(root, (n) => {
      if (n.hasError) return;
      if (n.type === "for_statement" && this.rules.rangeFor) this.iteratorLoop(n) || this.indexLoop(n);
      else if (n.type === "call_expression" && this.rules.expandAlgorithms) this.algorithm(n);
      else if (n.type === "structured_binding_declarator" && this.rules.spellOutBindings) this.binding(n);
    });
    // Rewrites are all-or-nothing, and an outer rewrite wins over one nested inside it
    // (the nested one is picked up by the next pass).
    const accepted: Edit[] = [];
    for (const group of this.groups) {
      const clash = group.some((e) => accepted.some((a) => e.start < a.end && a.start < e.end));
      if (!clash) accepted.push(...group);
    }
    return accepted;
  }

  // -- helpers

  private indentOf(n: Node): string {
    const lineStart = this.src.lastIndexOf("\n", n.startIndex - 1) + 1;
    return /^[ \t]*/.exec(this.src.slice(lineStart))![0];
  }

  private freeName(scope: Node, candidates: string[]): string | null {
    return candidates.find((c) => c && !new RegExp(`\\b${c}\\b`).test(scope.text)) ?? null;
  }

  /** "nodes_" -> "node"; anything that is not a plain plural -> "". */
  private singular(container: string): string {
    const word = /(\w+?)_*$/.exec(container.replace(/^.*(\.|->)/, ""))?.[1] ?? "";
    if (!/^[A-Za-z_]\w*$/.test(word)) return "";
    if (/ies$/.test(word)) return word.slice(0, -3) + "y";
    if (/[^s]s$/.test(word) && word.length > 2) return word.slice(0, -1);
    return "";
  }

  private uses(scope: Node, name: string): Node[] {
    const out: Node[] = [];
    walk(scope, (n) => {
      if (n.type === "identifier" && n.text === name) out.push(n);
    });
    return out;
  }

  /** Declared type of a variable, with aliases followed and decoration removed. */
  private typeOf(expr: Node | null | undefined): string {
    if (!expr) return "";
    let name = "";
    if (expr.type === "identifier") name = expr.text;
    else if (expr.type === "field_expression") name = expr.childForFieldName("field")?.text ?? "";
    if (!name || !Object.hasOwn(this.ctx.variables, name)) return "";
    return this.cleanType(this.ctx.variables[name]);
  }

  private cleanType(raw: string): string {
    let t = raw;
    for (let i = 0; i < 6; i++) {
      t = t.replace(/\b(const|volatile|typename|struct|class)\b/g, "").replace(/\bstd::/g, "").replace(/[&*\s]+$/g, "").replace(/\s+/g, "").trim();
      if (!Object.hasOwn(this.ctx.aliases, t)) break;
      t = this.ctx.aliases[t];
    }
    return t;
  }

  private static shape(type: string): "pair" | "tuple" | null {
    if (/^pair</.test(type)) return "pair";
    if (/^tuple</.test(type)) return "tuple";
    return null;
  }

  /** Shape of the elements of a container type. */
  private elementShape(type: string): "pair" | "tuple" | null {
    if (/^(unordered_|flat_)?(multi)?map</.test(type)) return "pair";
    const m = /^\w+<(.*)>$/.exec(type);
    return m ? Rewriter.shape(this.cleanType(m[1])) : null;
  }

  // -- loops

  /** for (auto it = xs.begin(); it != xs.end(); ++it) use(*it);  ->  for (auto& x : xs) use(x); */
  private iteratorLoop(n: Node): boolean {
    const init = n.childForFieldName("initializer");
    const cond = n.childForFieldName("condition");
    const update = n.childForFieldName("update");
    const body = n.childForFieldName("body");
    if (!init || !cond || !update || !body || init.type !== "declaration" || cond.type !== "binary_expression") return false;
    const decls = init.childrenForFieldName("declarator") as Node[];
    if (decls.length !== 1 || decls[0].type !== "init_declarator") return false;
    const it = decls[0].childForFieldName("declarator");
    const begin = rangeEnd(decls[0].childForFieldName("value"));
    const end = rangeEnd(cond.childForFieldName("right"));
    if (!it || it.type !== "identifier" || !begin || !end) return false;
    if (!/^c?begin$/.test(begin.method) || !/^c?end$/.test(end.method) || begin.object !== end.object) return false;
    if (cond.childForFieldName("left")?.text !== it.text || cond.childForFieldName("operator")?.text !== "!=") return false;
    if (update.type !== "update_expression" || update.childForFieldName("argument")?.text !== it.text || !update.text.includes("++")) return false;

    const uses = this.uses(body, it.text);
    const isMap = uses.some((u) => u.parent?.type === "field_expression" && /^(first|second)$/.test(u.parent.childForFieldName("field")?.text ?? ""));
    const name = this.freeName(body, [isMap ? "entry" : this.singular(begin.object), "item", "elem"]);
    if (!name) return false;

    const edits: Edit[] = [{ start: init.startIndex, end: update.endIndex, text: `auto& ${name} : ${begin.object}` }];
    for (const u of uses) {
      const p = u.parent;
      if (p?.type === "pointer_expression" && p.childForFieldName("operator")?.text === "*") {
        const outer = p.parent?.type === "parenthesized_expression" ? p.parent : p;
        edits.push({ start: outer.startIndex, end: outer.endIndex, text: name });
      } else if (p?.type === "field_expression" && p.childForFieldName("argument")?.id === u.id && p.childForFieldName("operator")?.text === "->") {
        edits.push({ start: u.startIndex, end: p.childForFieldName("field")!.startIndex, text: `${name}.` });
      } else {
        return false; // the iterator itself is needed (erase, arithmetic, comparison)
      }
    }
    this.add("iterator loop shown as range-for", edits);
    return true;
  }

  /** for (size_t i = 0; i < xs.size(); ++i) use(xs[i]);  ->  for (auto& x : xs) use(x); */
  private indexLoop(n: Node): boolean {
    const init = n.childForFieldName("initializer");
    const cond = n.childForFieldName("condition");
    const update = n.childForFieldName("update");
    const body = n.childForFieldName("body");
    if (!init || !cond || !update || !body || init.type !== "declaration" || cond.type !== "binary_expression") return false;
    const decls = init.childrenForFieldName("declarator") as Node[];
    if (decls.length !== 1 || decls[0].type !== "init_declarator") return false;
    const index = decls[0].childForFieldName("declarator");
    if (!index || index.type !== "identifier" || decls[0].childForFieldName("value")?.text !== "0") return false;
    if (cond.childForFieldName("left")?.text !== index.text || cond.childForFieldName("operator")?.text !== "<") return false;
    const size = rangeEnd(cond.childForFieldName("right"));
    if (!size || !/^(size|length)$/.test(size.method) || !/^[A-Za-z_]\w*$/.test(size.object)) return false;
    if (update.type !== "update_expression" || update.childForFieldName("argument")?.text !== index.text || !update.text.includes("++")) return false;

    const name = this.freeName(body, [this.singular(size.object), "item", "elem"]);
    if (!name) return false;
    const edits: Edit[] = [{ start: init.startIndex, end: update.endIndex, text: `auto& ${name} : ${size.object}` }];
    const elementOf = (u: Node): Node | null => {
      const list = u.parent;
      const sub = list?.parent;
      const ok = list?.type === "subscript_argument_list" && list.namedChildCount === 1 && sub?.type === "subscript_expression" && sub.childForFieldName("argument")?.text === size.object;
      return ok ? sub! : null;
    };
    const indexUses = this.uses(body, index.text);
    if (indexUses.length === 0) return false; // a plain "repeat n times" loop
    for (const u of indexUses) {
      const sub = elementOf(u);
      if (!sub) return false; // the index is used for something else
      edits.push({ start: sub.startIndex, end: sub.endIndex, text: name });
    }
    // The container must not be touched in any other way (it could change size).
    const covered = (u: Node) => edits.some((e) => e.start <= u.startIndex && u.endIndex <= e.end);
    if (!this.uses(body, size.object).every(covered)) return false;
    this.add("index loop shown as range-for", edits);
    return true;
  }

  // -- algorithms

  private algorithm(call: Node): void {
    const fn = call.childForFieldName("function");
    if (!fn || fn.type === "field_expression") return;
    const name = baseName(fn);
    if (!/^(for_each|any_of|all_of|none_of|count_if|find_if|find_if_not|transform)$/.test(name)) return;
    const args = named(call.childForFieldName("arguments"));
    if (this.keepIterators && name.startsWith("find_if")) return;

    let range: string;
    let rest: Node[];
    const b = rangeEnd(args[0]);
    const e = rangeEnd(args[1]);
    if (b && e && /^c?begin$/.test(b.method) && /^c?end$/.test(e.method) && b.object === e.object) {
      range = b.object;
      rest = args.slice(2);
    } else if (args.length >= 2 && args[0].type !== "lambda_expression") {
      range = args[0].text; // std::ranges form
      rest = args.slice(1);
    } else return;
    if (range.includes("\n")) return;

    const fnArg = rest[rest.length - 1];
    if (!fnArg || rest.length !== (name === "transform" ? 2 : 1)) return;
    let param: string;
    let paramName: string;
    let result: string | null = null; // the lambda's single returned expression
    let lambdaBody: Node | null = null;
    if (fnArg.type === "lambda_expression") {
      const params = named(fnArg.childForFieldName("declarator")?.childForFieldName("parameters"));
      lambdaBody = fnArg.childForFieldName("body");
      const declarator = params[0]?.childForFieldName("declarator");
      if (params.length !== 1 || params[0].type !== "parameter_declaration" || !declarator || !lambdaBody) return;
      param = collapse(params[0].text);
      paramName = declarator.text.replace(/^[&*\s]+/, "");
      const stmts = named(lambdaBody);
      if (stmts.length === 1 && stmts[0].type === "return_statement" && stmts[0].namedChild(0)) result = collapse(stmts[0].namedChild(0)!.text);
    } else if (fnArg.type === "identifier" && call.parent && this.freeName(call.parent, ["item"])) {
      param = "auto& item";
      paramName = "item";
      result = `${fnArg.text}(item)`;
    } else return;

    // The call must be the whole of a statement that sits directly in a block.
    let stmt: Node | null = call.parent;
    let target = ""; // "bool ok", "ok" or "return"
    let targetName = "";
    let declType = "";
    if (stmt?.type === "expression_statement") {
      // nothing to bind
    } else if (stmt?.type === "return_statement") {
      target = "return";
    } else if (stmt?.type === "assignment_expression" && stmt.childForFieldName("right")?.id === call.id && stmt.childForFieldName("operator")?.text === "=" && stmt.parent?.type === "expression_statement") {
      targetName = target = stmt.childForFieldName("left")!.text;
      stmt = stmt.parent;
    } else if (stmt?.type === "init_declarator" && stmt.childForFieldName("value")?.id === call.id && stmt.parent?.type === "declaration") {
      const decl = stmt.parent;
      if ((decl.childrenForFieldName("declarator") as Node[]).length !== 1 || stmt.childForFieldName("declarator")?.type !== "identifier") return;
      targetName = stmt.childForFieldName("declarator")!.text;
      declType = collapse(this.src.slice(decl.startIndex, stmt.startIndex));
      target = `${declType} ${targetName}`;
      stmt = decl;
    } else return;
    if (!stmt || stmt.parent?.type !== "compound_statement" || targetName.includes("\n")) return;

    const i0 = this.indentOf(stmt);
    const i1 = i0 + this.unit;
    const i2 = i1 + this.unit;
    const loop = `for (${param} : ${range}) {`;
    const whole = (lines: string[]) => this.add(`${name} shown as a loop`, [{ start: stmt!.startIndex, end: stmt!.endIndex, text: lines.join("\n") }]);
    const typed = (fallback: string) => (declType ? `${/^auto\b/.test(declType) ? fallback : declType} ${targetName}` : targetName);

    if (name === "for_each") {
      if (target || !lambdaBody) return;
      // The lambda body becomes the loop body as it stands; leaving the lambda early is "continue".
      const edits: Edit[] = [
        { start: stmt.startIndex, end: lambdaBody.startIndex, text: `for (${param} : ${range}) ` },
        { start: lambdaBody.endIndex, end: stmt.endIndex, text: "" },
      ];
      let ok = true;
      const visit = (node: Node) => {
        if (node.type === "lambda_expression") return;
        if (node.type === "return_statement") {
          if (node.namedChildCount > 0) ok = false;
          else edits.push({ start: node.startIndex, end: node.endIndex, text: "continue;" });
          return;
        }
        for (const c of node.namedChildren as Node[]) visit(c);
      };
      visit(lambdaBody);
      if (ok) this.add("for_each shown as a loop", edits);
      return;
    }

    if (result === null) return;

    if (name === "transform") {
      const out = rest[0];
      if (target || out.type !== "call_expression" || baseName(out.childForFieldName("function")) !== "back_inserter") return;
      const dest = named(out.childForFieldName("arguments"))[0];
      if (!dest) return;
      whole([loop, `${i1}${dest.text}.push_back(${result});`, `${i0}}`]);
      return;
    }

    if (name === "any_of" || name === "all_of" || name === "none_of") {
      const hit = name === "all_of" ? negate(result) : result;
      const onHit = name === "any_of";
      if (target === "return") {
        whole([loop, `${i1}if (${hit}) return ${onHit};`, `${i0}}`, `${i0}return ${!onHit};`]);
      } else if (target) {
        whole([`${typed("bool")} = ${!onHit};`, `${i0}${loop}`, `${i1}if (${hit}) {`, `${i2}${targetName} = ${onHit};`, `${i2}break;`, `${i1}}`, `${i0}}`]);
      }
      return;
    }

    if (name === "count_if") {
      if (!target || target === "return") return;
      whole([`${typed("int")} = 0;`, `${i0}${loop}`, `${i1}if (${result}) ${targetName}++;`, `${i0}}`]);
      return;
    }

    // find_if / find_if_not: the result is an iterator, so the loop keeps one.
    if (!target || target === "return" || !/^[A-Za-z_][\w.]*$/.test(range)) return;
    whole([
      `${declType ? `${declType} ` : ""}${targetName} = ${range}.begin();`,
      `${i0}for (; ${targetName} != ${range}.end(); ++${targetName}) {`,
      `${i1}${param} = *${targetName};`,
      `${i1}if (${name === "find_if" ? result : negate(result)}) break;`,
      `${i0}}`,
    ]);
    void paramName;
  }

  // -- structured bindings

  private binding(sb: Node): void {
    const names = named(sb).map((c) => c.text);
    if (names.length < 2 || names.some((x) => !/^[A-Za-z_]\w*$/.test(x))) return;
    const access = (shape: "pair" | "tuple", of: string, i: number) => (shape === "pair" ? `${of}.${i === 0 ? "first" : "second"}` : `get<${i}>(${of})`);
    const usable = (shape: "pair" | "tuple" | null): shape is "pair" | "tuple" => shape === "tuple" || (shape === "pair" && names.length === 2);

    // Walk up through "&" / "&&" to the declaration or loop that owns the binding.
    let owner: Node | null = sb.parent;
    let declarator: Node = sb;
    while (owner && (owner.type === "reference_declarator" || owner.type === "init_declarator")) {
      if (owner.type === "reference_declarator") declarator = owner;
      owner = owner.parent;
    }
    if (!owner) return;
    const typeNode = owner.childForFieldName("type");
    if (!typeNode) return;
    const prefix = collapse(this.src.slice(owner.type === "for_range_loop" ? typeNode.startIndex : owner.startIndex, sb.startIndex)).replace(/\s*&&$/, "&").replace(/\s+&$/, "&");

    if (owner.type === "for_range_loop") {
      const right = owner.childForFieldName("right");
      const body = owner.childForFieldName("body");
      const shape = this.elementShape(this.typeOf(right));
      if (!right || !body || body.type !== "compound_statement" || !usable(shape)) return;
      const name = this.freeName(body, ["entry", "item", "elem"]);
      if (!name) return;
      const inner = this.indentOf(owner) + this.unit;
      const lines = names.map((x, i) => `${inner}${prefix} ${x} = ${access(shape, name, i)};`).join("\n");
      // Put the new lines first in the body; anything after "{" on the same line moves below them.
      const afterBrace = body.startIndex + 1;
      const rest = /^[ \t]*/.exec(this.src.slice(afterBrace))![0].length;
      const sameLine = !/[\r\n]/.test(this.src[afterBrace + rest] ?? "\n");
      this.add("structured binding spelled out", [
        { start: sb.startIndex, end: sb.endIndex, text: name },
        sameLine ? { start: afterBrace, end: afterBrace + rest, text: `\n${lines}\n${inner}` } : { start: afterBrace, end: afterBrace, text: `\n${lines}` },
      ]);
      return;
    }

    if (owner.type !== "declaration" || owner.parent?.type !== "compound_statement") return;
    const init = sb.parent?.type === "init_declarator" ? sb.parent : declarator.parent;
    const value = init?.type === "init_declarator" ? init.childForFieldName("value") : null;
    if (!value || (owner.childrenForFieldName("declarator") as Node[]).length !== 1) return;

    let shape: "pair" | "tuple" | null = null;
    const simple = value.type === "identifier" || (value.type === "field_expression" && !value.text.includes("("));
    if (simple) shape = Rewriter.shape(this.typeOf(value));
    else if (value.type === "call_expression") {
      const fn = value.childForFieldName("function");
      const callee = baseName(fn);
      if (fn?.type !== "field_expression" && callee === "make_pair") shape = "pair";
      else if (fn?.type !== "field_expression" && (callee === "make_tuple" || callee === "tie")) shape = "tuple";
      else if (fn?.type === "field_expression") {
        // insert/emplace on a map or set returns (position, inserted).
        const receiver = this.typeOf(fn.childForFieldName("argument"));
        const method = fn.childForFieldName("field")?.text ?? "";
        if (PAIR_METHODS.has(method) && /^(unordered_|flat_)?(map|set)</.test(receiver)) shape = "pair";
        else if (method === "equal_range" && /^(unordered_|flat_)?(multi)?(map|set)</.test(receiver)) shape = "pair";
      }
    }
    if (!usable(shape)) return;

    const indent = this.indentOf(owner);
    const lines: string[] = [];
    let source = collapse(value.text);
    if (!simple) {
      const block = owner.parent;
      const temp = this.freeName(block, ["result", "found", "pair_"]);
      if (!temp) return;
      lines.push(`${prefix} ${temp} = ${source};`);
      source = temp;
    }
    names.forEach((x, i) => lines.push(`${prefix} ${x} = ${access(shape, source, i)};`));
    this.add("structured binding spelled out", [{ start: owner.startIndex, end: owner.endIndex, text: lines.join(`\n${indent}`) }]);
  }
}

/** Applies edits and reports, for each output line, the input line it starts on. */
function applyEdits(source: string, edits: Edit[]): IdiomResult {
  const notes: Notes = new Map();
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  const lineStarts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") lineStarts.push(i + 1);
  const lineOf = (offset: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  let text = "";
  const lineMap: number[] = [0];
  let pendingLine = false; // a newline was written; the next character starts a new output line
  const write = (chunk: string, sourceOffset: number, fromSource: boolean) => {
    for (let i = 0; i < chunk.length; i++) {
      if (pendingLine) {
        lineMap.push(lineOf(fromSource ? sourceOffset + i : sourceOffset));
        pendingLine = false;
      }
      if (chunk[i] === "\n") pendingLine = true;
    }
    text += chunk;
  };
  let pos = 0;
  for (const e of edits) {
    write(source.slice(pos, e.start), pos, true);
    write(e.text, e.start, false);
    pos = e.end;
    if (e.label) addNote(notes, lineOf(e.start), e.label);
  }
  write(source.slice(pos), pos, true);
  if (pendingLine) lineMap.push(lineOf(source.length));
  return { text, lineMap, notes };
}

export function rewriteIdioms(source: string, rules: RuleOptions, ctx: ProjectContext, keepIterators = false): IdiomResult {
  let text = source;
  let lineMap = source.split("\n").map((_, i) => i);
  const notes: Notes = new Map();
  if (!rules.rangeFor && !rules.expandAlgorithms && !rules.spellOutBindings) return { text, lineMap, notes };
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const tree = parse(text);
    let edits: Edit[];
    try {
      edits = new Rewriter(text, rules, ctx, keepIterators).collect(tree.rootNode);
    } finally {
      tree.delete();
    }
    if (edits.length === 0) break;
    const next = applyEdits(text, edits);
    for (const [line, list] of next.notes) for (const note of list) addNote(notes, lineMap[line] ?? 0, note);
    lineMap = next.lineMap.map((l) => lineMap[l] ?? lineMap[lineMap.length - 1]);
    text = next.text;
  }
  return { text, lineMap, notes };
}
