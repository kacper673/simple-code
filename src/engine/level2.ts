/**
 * Level 2 — pseudocode.
 *
 * Re-renders decluttered C++ as indentation-based pseudocode: types move out of the
 * way, iterators become "for each", pointers disappear, common STL calls get plain
 * names. Anything the renderer does not recognise is passed through as source text,
 * so nothing is silently dropped except declarations that carry no logic
 * (includes, using-directives, access specifiers, forward declarations).
 */
import { ARITHMETIC } from "./level1";
import { parse, type Node } from "./parser";

export interface Rendered {
  text: string;
  /** lineMap[i] = zero-based source line that output line i came from. */
  lineMap: number[];
}

const INDENT = "    ";

// ---------------------------------------------------------------- types

const INT_TYPES =
  /^(unsigned|signed|short|long|int|size_t|ssize_t|ptrdiff_t|u?int(_fast|_least)?\d+_t|u?intptr_t|u?intmax_t|char|wchar_t|char\d+_t|byte|u?int\d+)( (unsigned|signed|short|long|int|char))*$/;
const LIST_TYPES = new Set(["vector", "list", "deque", "array", "span", "forward_list", "initializer_list", "valarray"]);
const SET_TYPES = new Set(["set", "unordered_set", "multiset", "unordered_multiset", "flat_set"]);
const MAP_TYPES = new Set(["map", "unordered_map", "multimap", "unordered_multimap", "flat_map"]);
const STRING_TYPES = new Set(["string", "string_view", "wstring", "u8string", "u16string", "u32string"]);

function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "<" || ch === "(" || ch === "[") depth++;
    else if (ch === ">" || ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** "vector<pair<int, string>>*" -> "list of (int, string)" */
export function humanType(raw: string): string {
  let t = raw.replace(/\s+/g, " ").trim();
  t = t.replace(/^(struct|class|enum|typename|static|extern|const) /g, "");
  t = t.replace(/[\s*&]+$/g, "").trim();
  t = t.replace(/^.*::(?=[A-Za-z_]\w*(<|$))/, (m) => (m.includes("<") ? m : ""));
  if (t === "" || t === "auto" || t === "decltype(auto)") return "";
  const m = /^([A-Za-z_]\w*)\s*<(.*)>$/.exec(t);
  if (m) {
    const name = m[1];
    const args = splitTopLevel(m[2]).map((a) => humanType(a) || a);
    if (LIST_TYPES.has(name)) return `list of ${args[0]}`;
    if (SET_TYPES.has(name)) return `set of ${args[0]}`;
    if (MAP_TYPES.has(name)) return `map of ${args[0]} to ${args[1] ?? "?"}`;
    if (name === "pair" || name === "tuple") return `(${args.join(", ")})`;
    if (name === "optional") return `optional ${args[0]}`;
    if (name === "queue") return `queue of ${args[0]}`;
    if (name === "stack") return `stack of ${args[0]}`;
    if (name === "priority_queue") return `priority queue of ${args[0]}`;
    if (name === "function") return "function";
    if (name === "basic_string") return "string";
    return `${name} of ${args.join(", ")}`;
  }
  if (STRING_TYPES.has(t) || t === "char*" || t === "char *") return "string";
  if (INT_TYPES.test(t)) return t === "char" ? "char" : "int";
  if (t === "double" || t === "float" || t === "long double") return "float";
  return t;
}

function isContainer(human: string): boolean {
  return /^(list|set|map|queue|stack|priority queue) of |^string$/.test(human);
}

// ---------------------------------------------------------------- renderer

class Renderer {
  private lines: { text: string; src: number }[] = [];

  constructor(private readonly src: string) {}

  render(root: Node): Rendered {
    this.items(root.namedChildren as Node[], 0, true);
    // Collapse runs of blank lines and trim the ends.
    const out: { text: string; src: number }[] = [];
    for (const l of this.lines) {
      if (l.text === "" && (out.length === 0 || out[out.length - 1].text === "")) continue;
      out.push(l);
    }
    while (out.length && out[out.length - 1].text === "") out.pop();
    return { text: out.map((l) => l.text).join("\n") + "\n", lineMap: out.map((l) => l.src) };
  }

  // -- emit helpers

  private emit(indent: number, text: string, node: Node): void {
    this.lines.push({ text: INDENT.repeat(indent) + text, src: node.startPosition.row });
  }

  private blank(node: Node, atEnd = false): void {
    this.lines.push({ text: "", src: atEnd ? node.endPosition.row : node.startPosition.row });
  }

  /** Run `fn` and return what it emitted instead of keeping it in the output. */
  private capture(fn: () => void): string[] {
    const saved = this.lines;
    this.lines = [];
    fn();
    const got = this.lines.map((l) => l.text.trim()).filter(Boolean);
    this.lines = saved;
    return got;
  }

  private raw(indent: number, node: Node): void {
    const lines = node.text.split(/\r?\n/);
    lines.forEach((l, i) => {
      const t = l.trim().replace(/;$/, "");
      if (t) this.lines.push({ text: INDENT.repeat(indent) + t, src: node.startPosition.row + i });
    });
  }

  // -- top level and class members

  private items(nodes: Node[], indent: number, spaced: boolean): void {
    for (const n of nodes) this.item(n, indent, spaced);
  }

  private item(n: Node, indent: number, spaced: boolean): void {
    switch (n.type) {
      case "preproc_include":
      case "using_declaration":
      case "namespace_alias_definition":
      case "access_specifier":
      case "friend_declaration":
      case "static_assert_declaration":
      case "preproc_call":
      case "preproc_function_def":
      case "preproc_else":
      case "preproc_elif":
        return;
      case "comment":
        return this.comment(n, indent);
      case "preproc_def": {
        const name = n.childForFieldName("name")?.text;
        const value = n.childForFieldName("value")?.text.trim();
        if (name && value) this.emit(indent, `constant ${name} = ${value}`, n);
        return;
      }
      case "preproc_ifdef":
      case "preproc_if":
        return this.items(
          (n.namedChildren as Node[]).filter((c) => !["identifier", "preproc_arg"].includes(c.type) && c.id !== n.childForFieldName("condition")?.id),
          indent,
          spaced,
        );
      case "namespace_definition":
      case "linkage_specification": {
        const body = n.childForFieldName("body");
        if (!body) return;
        return body.type === "declaration_list"
          ? this.items(body.namedChildren as Node[], indent, spaced)
          : this.item(body, indent, spaced);
      }
      case "template_declaration": {
        const inner = n.namedChildren[n.namedChildCount - 1];
        if (inner) this.item(inner, indent, spaced);
        return;
      }
      case "class_specifier":
      case "struct_specifier":
      case "union_specifier":
        return this.classDef(n, indent);
      case "enum_specifier":
        return this.enumDef(n, indent);
      case "function_definition":
        if (spaced) this.blank(n);
        this.functionDef(n, indent);
        if (spaced) this.blank(n, true);
        return;
      case "alias_declaration":
      case "type_definition": {
        const name = n.childForFieldName("name") ?? n.childForFieldName("declarator");
        const type = n.childForFieldName("type");
        if (name && type) this.emit(indent, `type ${name.text} = ${humanType(type.text) || type.text}`, n);
        return;
      }
      case "field_declaration":
        return this.fieldDecl(n, indent);
      case "declaration": {
        const type = n.childForFieldName("type");
        if (type && ["class_specifier", "struct_specifier", "enum_specifier"].includes(type.type) && type.childForFieldName("body")) {
          this.item(type, indent, spaced);
        }
        return this.statement(n, indent);
      }
      default:
        return this.statement(n, indent);
    }
  }

  private comment(n: Node, indent: number): void {
    const text = n.text;
    if (/^\/[\/*]\s*(end\s+(of\s+)?)?namespace\b/.test(text)) return; // "} // namespace foo" closers
    if (text.startsWith("//")) return this.emit(indent, text.trim(), n);
    const body = text.replace(/^\/\*+/, "").replace(/\*+\/$/, "");
    body.split(/\r?\n/).forEach((l, i) => {
      const t = l.replace(/^\s*\*?\s?/, "").trimEnd();
      if (t) this.lines.push({ text: `${INDENT.repeat(indent)}// ${t}`, src: n.startPosition.row + i });
    });
  }

  private classDef(n: Node, indent: number): void {
    const body = n.childForFieldName("body");
    const name = n.childForFieldName("name");
    if (!body) return; // forward declaration
    const bases = (n.namedChildren as Node[])
      .filter((c) => c.type === "base_class_clause")
      .flatMap((c) => (c.namedChildren as Node[]).filter((b) => b.type !== "access_specifier" && b.type !== "attribute_declaration"))
      .map((b) => humanType(b.text) || b.text);
    const kind = n.type === "class_specifier" ? "class" : n.type === "union_specifier" ? "union" : "record";
    this.blank(n);
    this.emit(indent, `${kind} ${name ? name.text : "(anonymous)"}${bases.length ? ` extends ${bases.join(", ")}` : ""}:`, n);
    const before = this.lines.length;
    this.items(body.namedChildren as Node[], indent + 1, false);
    if (this.lines.length === before) this.emit(indent + 1, "(empty)", body);
    this.blank(n, true);
  }

  private enumDef(n: Node, indent: number): void {
    const body = n.childForFieldName("body");
    if (!body) return;
    const values = (body.namedChildren as Node[])
      .filter((c) => c.type === "enumerator")
      .map((c) => {
        const v = c.childForFieldName("value");
        return (c.childForFieldName("name")?.text ?? c.text) + (v ? ` = ${this.ex(v)}` : "");
      });
    this.emit(indent, `enum ${n.childForFieldName("name")?.text ?? ""}: ${values.join(", ")}`.replace("  ", " "), n);
  }

  private fieldDecl(n: Node, indent: number): void {
    const type = n.childForFieldName("type");
    const decls = n.childrenForFieldName("declarator") as Node[];
    if (type && ["class_specifier", "struct_specifier", "enum_specifier", "union_specifier"].includes(type.type) && type.childForFieldName("body")) {
      this.item(type, indent, false);
      if (!decls.length) return;
    }
    const human = type ? humanType(type.text) : "";
    for (const d of decls) {
      const fn = this.findFunctionDeclarator(d);
      if (fn) {
        this.emit(indent, this.signature(fn, type, null), n);
        continue;
      }
      const def = n.childForFieldName("default_value");
      const suffix = d.type === "array_declarator" ? `list of ${human}` : human;
      this.emit(indent, `field ${this.declName(d)}${suffix ? `: ${suffix}` : ""}${def ? ` = ${this.initValue(def, human)}` : ""}`, n);
    }
  }

  // -- functions

  private findFunctionDeclarator(d: Node | null): Node | null {
    let cur = d;
    while (cur) {
      if (cur.type === "function_declarator") return cur;
      if (!["pointer_declarator", "reference_declarator", "parenthesized_declarator"].includes(cur.type)) return null;
      cur = cur.childForFieldName("declarator") ?? cur.namedChildren.find((c) => c && c.type.endsWith("declarator")) ?? null;
    }
    return null;
  }

  private params(list: Node | null): string {
    if (!list) return "";
    return (list.namedChildren as Node[])
      .filter((p) => p.type !== "comment")
      .map((p) => {
        if (p.type === "variadic_parameter_declaration" || p.text === "...") return "...";
        const type = p.childForFieldName("type");
        const decl = p.childForFieldName("declarator");
        const def = p.childForFieldName("default_value");
        let human = type ? humanType(type.text) : "";
        const name = decl ? this.declName(decl) : "";
        if (!name && human === "void") return "";
        // char* is a string; any further pointer or [] level is a list.
        const stars = decl ? (decl.text.match(/\*/g) ?? []).length : 0;
        const arrays = decl ? (decl.text.match(/\[/g) ?? []).length : 0;
        let levels = arrays;
        if (human === "char" && stars + arrays > 0) {
          human = "string";
          levels = stars + arrays - 1;
        }
        for (let i = 0; i < levels; i++) human = `list of ${human}`;
        const head = name ? (human ? `${name}: ${human}` : name) : human || p.text;
        return def ? `${head} = ${this.ex(def)}` : head;
      })
      .filter(Boolean)
      .join(", ");
  }

  /** "function Graph.connect(from: string, to: string) -> bool" */
  private signature(fn: Node, type: Node | null, def: Node | null): string {
    const nameNode = fn.childForFieldName("declarator");
    const params = this.params(fn.childForFieldName("parameters"));
    const nameText = nameNode ? nameNode.text : "?";
    if (nameText.includes("~")) return `destructor ${nameText.replace(/^.*~/, "")}()`;
    if (nameNode && (nameNode.type === "operator_name" || /(^|::)operator\b/.test(nameText))) {
      const ret = type ? humanType(type.text) : "";
      return `operator ${nameText.replace(/^.*operator\s*/, "")}(${params})${ret && ret !== "void" ? ` -> ${ret}` : ""}`;
    }
    const name = nameNode ? this.ex(nameNode) : "?";
    if (!type) return `constructor ${name.replace(/\.[^.]+$/, "")}(${params})`;
    const ret = humanType(type.text);
    void def;
    return `function ${name}(${params})${ret && ret !== "void" ? ` -> ${ret}` : ""}`;
  }

  private functionDef(n: Node, indent: number): void {
    const fn = this.findFunctionDeclarator(n.childForFieldName("declarator"));
    if (!fn) return this.raw(indent, n);
    const children = n.namedChildren as Node[];
    if (children.some((c) => c.type === "delete_method_clause")) return;
    const sig = this.signature(fn, n.childForFieldName("type"), n);
    if (children.some((c) => c.type === "default_method_clause" || c.type === "pure_virtual_clause")) {
      return this.emit(indent, `${sig}  (default behaviour)`, n);
    }
    this.emit(indent, `${sig}:`, n);
    const before = this.lines.length;
    for (const init of children.filter((c) => c.type === "field_initializer_list")) {
      for (const f of (init.namedChildren as Node[]).filter((c) => c.type === "field_initializer")) {
        const target = f.namedChild(0);
        const value = f.namedChild(1);
        if (!target) continue;
        const args = value ? (value.namedChildren as Node[]).map((a) => this.ex(a)) : [];
        const rhs = args.length === 0 ? "default" : args.length === 1 ? args[0] : `(${args.join(", ")})`;
        this.emit(indent + 1, `${this.ex(target)} = ${rhs}`, f);
      }
    }
    const body = n.childForFieldName("body");
    if (body) this.block(body, indent + 1, false);
    if (this.lines.length === before) this.emit(indent + 1, "do nothing", body ?? n);
  }

  // -- statements

  private block(n: Node, indent: number, placeholder = true): void {
    const before = this.lines.length;
    if (n.type === "compound_statement") {
      let prevEnd = -1;
      for (const c of n.namedChildren as Node[]) {
        // Keep the author's paragraph breaks: they usually separate steps of the algorithm.
        if (prevEnd >= 0 && c.startPosition.row - prevEnd > 1 && this.lines.length > before) this.blank(c);
        this.statement(c, indent);
        prevEnd = c.endPosition.row;
      }
    } else {
      this.statement(n, indent);
    }
    if (placeholder && this.lines.length === before) this.emit(indent, "do nothing", n);
  }

  private statement(n: Node, indent: number): void {
    switch (n.type) {
      case "comment":
        return this.comment(n, indent);
      case "compound_statement":
        return this.block(n, indent, false);
      case "declaration":
        for (const line of this.declLines(n)) this.emit(indent, line, n);
        return;
      case "expression_statement": {
        const e = n.namedChild(0);
        if (!e) return;
        const text = this.statementExpr(e);
        if (text) this.emit(indent, text, n);
        return;
      }
      case "return_statement": {
        const e = n.namedChild(0);
        return this.emit(indent, e ? `return ${this.ex(e)}` : "return", n);
      }
      case "break_statement":
        return this.emit(indent, "break", n);
      case "continue_statement":
        return this.emit(indent, "continue", n);
      case "throw_statement": {
        const e = n.namedChild(0);
        return this.emit(indent, e ? `raise ${this.ex(e)}` : "re-raise the current error", n);
      }
      case "if_statement":
        return this.ifStatement(n, indent, "if");
      case "while_statement": {
        const cond = this.condition(n.childForFieldName("condition"), indent, n);
        this.emit(indent, cond === "true" || cond === "1" ? "loop forever:" : `while ${cond}:`, n);
        return this.body(n, indent);
      }
      case "do_statement": {
        this.emit(indent, "do:", n);
        this.body(n, indent);
        const cond = n.childForFieldName("condition");
        return this.emit(indent, `while ${cond ? this.unparen(this.ex(cond)) : "?"}`, cond ?? n);
      }
      case "for_range_loop": {
        const decl = n.childForFieldName("declarator");
        const right = n.childForFieldName("right");
        this.emit(indent, `for each ${decl ? this.declName(decl) : "item"} in ${right ? this.ex(right) : "?"}:`, n);
        return this.body(n, indent);
      }
      case "for_statement":
        return this.forStatement(n, indent);
      case "switch_statement":
        return this.switchStatement(n, indent);
      case "try_statement":
        return this.tryStatement(n, indent);
      case "function_definition":
        return this.functionDef(n, indent);
      case "class_specifier":
      case "struct_specifier":
      case "enum_specifier":
      case "alias_declaration":
      case "type_definition":
      case "using_declaration":
      case "template_declaration":
      case "preproc_include":
      case "preproc_def":
      case "preproc_ifdef":
      case "preproc_if":
      case "preproc_call":
      case "static_assert_declaration":
        return this.item(n, indent, false);
      case "labeled_statement": {
        const label = n.childForFieldName("label");
        this.emit(indent, `label ${label?.text ?? ""}:`, n);
        for (const c of n.namedChildren as Node[]) if (c.id !== label?.id) this.statement(c, indent);
        return;
      }
      case "goto_statement":
        return this.emit(indent, `go to ${n.namedChild(0)?.text ?? "?"}`, n);
      default:
        return this.raw(indent, n);
    }
  }

  private body(n: Node, indent: number): void {
    const body = n.childForFieldName("body");
    if (body) this.block(body, indent + 1);
    else this.emit(indent + 1, "do nothing", n);
  }

  /** Renders an if/while condition; a declaration inside it is hoisted to its own line. */
  private condition(clause: Node | null, indent: number, owner: Node): string {
    if (!clause) return "?";
    if (clause.type !== "condition_clause") return this.unparen(this.ex(clause));
    const init = clause.childForFieldName("initializer");
    if (init) {
      const inner = init.type === "init_statement" ? init.namedChild(0) : init;
      if (inner) this.statement(inner, indent);
    }
    const value = clause.childForFieldName("value");
    if (!value) return "?";
    if (value.type === "declaration") {
      for (const line of this.declLines(value)) this.emit(indent, line, owner);
      const d = value.childForFieldName("declarator");
      return d ? this.declName(d) : "?";
    }
    return this.unparen(this.ex(value));
  }

  private ifStatement(n: Node, indent: number, keyword: string): void {
    const cond = this.condition(n.childForFieldName("condition"), indent, n);
    this.emit(indent, `${keyword} ${cond}:`, n);
    const then = n.childForFieldName("consequence");
    if (then) this.block(then, indent + 1);
    const alt = n.childForFieldName("alternative");
    if (!alt) return;
    const inner = alt.type === "else_clause" ? (alt.namedChildren as Node[]).find((c) => c.type !== "comment") : alt;
    if (!inner) return;
    if (inner.type === "if_statement") return this.ifStatement(inner, indent, "else if");
    this.emit(indent, "else:", alt);
    this.block(inner, indent + 1);
  }

  private forStatement(n: Node, indent: number): void {
    const init = n.childForFieldName("initializer");
    const cond = n.childForFieldName("condition");
    const update = n.childForFieldName("update");
    const header = this.countingLoop(init, cond, update);
    if (header) {
      this.emit(indent, header, n);
    } else {
      const initText = !init ? "" : init.type === "declaration" ? this.declLines(init).join(", ") : this.statementExpr(init);
      const parts = [
        initText ? `start with ${initText}` : "",
        cond ? `while ${this.ex(cond)}` : "",
        update ? `then ${this.statementExpr(update)}` : "",
      ].filter(Boolean);
      this.emit(indent, parts.length ? `loop (${parts.join("; ")}):` : "loop forever:", n);
    }
    this.body(n, indent);
  }

  /** Recognises `for (int i = a; i < b; ++i)` and iterator loops. */
  private countingLoop(init: Node | null, cond: Node | null, update: Node | null): string | null {
    if (!init || !cond || !update || cond.type !== "binary_expression") return null;
    let name: string;
    let startNode: Node | null;
    if (init.type === "declaration") {
      const decls = init.childrenForFieldName("declarator") as Node[];
      if (decls.length !== 1 || decls[0].type !== "init_declarator") return null;
      name = this.declName(decls[0]);
      startNode = decls[0].childForFieldName("value");
    } else if (init.type === "assignment_expression" && init.childForFieldName("operator")?.text === "=") {
      name = init.childForFieldName("left")?.text ?? "";
      startNode = init.childForFieldName("right");
    } else return null;
    if (!startNode || !/^\w+$/.test(name)) return null;

    const left = cond.childForFieldName("left");
    const right = cond.childForFieldName("right");
    const op = cond.childForFieldName("operator")?.text ?? "";
    if (!left || !right || left.text !== name) return null;

    let step = 0;
    if (update.type === "update_expression" && update.childForFieldName("argument")?.text === name) {
      step = update.text.includes("++") ? 1 : -1;
    } else if (update.type === "assignment_expression" && update.childForFieldName("left")?.text === name) {
      const k = Number(update.childForFieldName("right")?.text);
      const uop = update.childForFieldName("operator")?.text;
      if (Number.isFinite(k) && k > 0 && (uop === "+=" || uop === "-=")) step = uop === "+=" ? k : -k;
    }
    if (step === 0) return null;

    // Iterator loop: for (auto it = xs.begin(); it != xs.end(); ++it)
    const begin = this.methodCall(startNode);
    const end = this.methodCall(right);
    if (begin && end && /^c?r?begin$/.test(begin.method) && /^c?r?end$/.test(end.method) && begin.object === end.object) {
      return `for each ${name} in ${begin.method.includes("r") ? "reversed " : ""}${begin.object}:`;
    }

    const start = this.ex(startNode);
    const bound = this.ex(right);
    const shift = (delta: number) => {
      if (/^-?\d+$/.test(bound)) return String(Number(bound) + delta);
      const simple = /^[\w.()\[\]]+$/.test(bound) || /^length\(.*\)$/.test(bound);
      return `${simple ? bound : `(${bound})`} ${delta > 0 ? "+" : "-"} 1`;
    };
    const by = Math.abs(step) === 1 ? "" : ` step ${Math.abs(step)}`;
    if (step > 0 && (op === "<" || op === "!=")) return `for ${name} from ${start} to ${shift(-1)}${by}:`;
    if (step > 0 && op === "<=") return `for ${name} from ${start} to ${bound}${by}:`;
    if (step < 0 && (op === ">" || op === "!=")) return `for ${name} from ${start} down to ${shift(1)}${by}:`;
    if (step < 0 && op === ">=") return `for ${name} from ${start} down to ${bound}${by}:`;
    return null;
  }

  private switchStatement(n: Node, indent: number): void {
    this.emit(indent, `match ${this.condition(n.childForFieldName("condition"), indent, n)}:`, n);
    const body = n.childForFieldName("body");
    if (!body) return;
    let labels: string[] = [];
    let first: Node | null = null;
    for (const c of body.namedChildren as Node[]) {
      if (c.type === "comment") {
        this.comment(c, indent + 1);
        continue;
      }
      if (c.type !== "case_statement") {
        this.statement(c, indent + 1);
        continue;
      }
      const value = c.childForFieldName("value");
      labels.push(value ? this.ex(value) : "anything else");
      first ??= c;
      const stmts = (c.namedChildren as Node[]).filter((s) => s.id !== value?.id);
      if (stmts.length === 0) continue; // falls through to the next case: merge labels
      this.emit(indent + 1, `case ${labels.join(", ")}:`, first);
      labels = [];
      first = null;
      const before = this.lines.length;
      const flat = stmts.length === 1 && stmts[0].type === "compound_statement" ? (stmts[0].namedChildren as Node[]) : stmts;
      flat.forEach((s, i) => {
        if (s.type === "break_statement" && i === flat.length - 1) return;
        this.statement(s, indent + 2);
      });
      if (this.lines.length === before) this.emit(indent + 2, "do nothing", c);
    }
    if (labels.length && first) {
      this.emit(indent + 1, `case ${labels.join(", ")}:`, first);
      this.emit(indent + 2, "do nothing", first);
    }
  }

  private tryStatement(n: Node, indent: number): void {
    this.emit(indent, "try:", n);
    this.body(n, indent);
    for (const c of (n.namedChildren as Node[]).filter((x) => x.type === "catch_clause")) {
      const params = c.childForFieldName("parameters");
      const p = params?.namedChild(0);
      let what = "any error";
      if (p && p.type === "parameter_declaration") {
        const type = p.childForFieldName("type");
        const decl = p.childForFieldName("declarator");
        const human = type ? humanType(type.text) : "";
        what = decl ? `${human} as ${this.declName(decl)}` : human;
      }
      this.emit(indent, `on error (${what}):`, c);
      this.body(c, indent);
    }
  }

  // -- declarations

  private declName(d: Node): string {
    let cur: Node | null = d;
    while (cur) {
      switch (cur.type) {
        case "identifier":
        case "field_identifier":
        case "type_identifier":
          return cur.text;
        case "qualified_identifier":
        case "template_function":
          return this.ex(cur);
        case "structured_binding_declarator":
          return `(${(cur.namedChildren as Node[]).map((c) => c.text).join(", ")})`;
        case "destructor_name":
        case "operator_name":
          return cur.text;
      }
      const next: Node | null =
        cur.childForFieldName("declarator") ?? (cur.namedChildren as Node[]).find((c) => /declarator|identifier/.test(c.type)) ?? null;
      if (!next) return cur.text;
      cur = next;
    }
    return d.text;
  }

  private initValue(value: Node, human: string): string {
    if (value.type === "initializer_list") {
      const args = (value.namedChildren as Node[]).map((a) => this.ex(a));
      if (args.length === 0) return human ? `empty ${human}` : "empty";
      if (!human || isContainer(human) || human.startsWith("(")) return human.startsWith("(") ? `(${args.join(", ")})` : `[${args.join(", ")}]`;
      return `${human}(${args.join(", ")})`;
    }
    if (value.type === "argument_list") {
      const args = (value.namedChildren as Node[]).map((a) => this.ex(a));
      if (!human) return args.length === 1 ? args[0] : `(${args.join(", ")})`;
      if (/^(int|float|bool|char)$/.test(human) && args.length === 1) return args[0];
      if (/^list of /.test(human) && args.length === 2) return `${human} with ${args[0]} items, each ${args[1]}`;
      if (/^list of /.test(human) && args.length === 1) return `${human} with ${args[0]} items`;
      return `new ${human}(${args.join(", ")})`;
    }
    return this.unparen(this.ex(value));
  }

  private declLines(n: Node): string[] {
    const type = n.childForFieldName("type");
    const human = type ? humanType(type.text) : "";
    const out: string[] = [];
    for (const d of n.childrenForFieldName("declarator") as Node[]) {
      if (this.findFunctionDeclarator(d)) {
        const fn = this.findFunctionDeclarator(d)!;
        // `Foo f(a, b);` parses as a function prototype when arguments look like types; show prototypes only at file/class scope.
        if (n.parent?.type === "translation_unit" || n.parent?.type === "declaration_list" || n.parent?.type === "field_declaration_list") {
          out.push(this.signature(fn, type, null));
        } else {
          out.push(`${this.declName(d)} = new ${human}(${this.params(fn.childForFieldName("parameters"))})`);
        }
        continue;
      }
      const name = this.declName(d);
      if (d.type === "init_declarator") {
        const value = d.childForFieldName("value");
        const isArray = d.childForFieldName("declarator")?.type === "array_declarator";
        out.push(`${name} = ${value ? this.initValue(value, isArray ? `list of ${human}` : human) : "?"}`);
      } else if (d.type === "array_declarator") {
        const size = d.childForFieldName("size");
        out.push(`${name} = list of ${human}${size ? ` with ${this.ex(size)} items` : ""}`);
      } else if (isContainer(human)) {
        out.push(`${name} = empty ${human}`);
      } else if (human && !/^(int|float|bool|char)$/.test(human) && d.type === "identifier") {
        out.push(`${name} = new ${human}()`);
      } else {
        out.push(`declare ${name}${human ? `: ${human}` : ""}`);
      }
    }
    return out;
  }

  // -- expressions

  private unparen(s: string): string {
    if (!s.startsWith("(") || !s.endsWith(")")) return s;
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") depth--;
      if (depth === 0 && i < s.length - 1) return s;
    }
    return s.slice(1, -1);
  }

  private methodCall(n: Node | null): { object: string; method: string; args: Node[] } | null {
    if (!n || n.type !== "call_expression") return null;
    const fn = n.childForFieldName("function");
    const args = n.childForFieldName("arguments");
    if (!fn || fn.type !== "field_expression" || !args) return null;
    const obj = fn.childForFieldName("argument");
    const field = fn.childForFieldName("field");
    if (!obj || !field) return null;
    return { object: this.ex(obj), method: field.text.replace(/<.*$/, ""), args: args.namedChildren as Node[] };
  }

  /** Expression used as a whole statement: `i++` reads better as `i += 1`. */
  private statementExpr(e: Node): string {
    if (e.type === "update_expression") {
      const arg = e.childForFieldName("argument");
      return `${arg ? this.ex(arg) : "?"} ${e.text.includes("++") ? "+=" : "-="} 1`;
    }
    if (e.type === "delete_expression") return ""; // memory management, not logic
    if (e.type === "comma_expression") {
      return (e.namedChildren as Node[]).map((c) => this.statementExpr(c)).filter(Boolean).join(", ");
    }
    return this.ex(e);
  }

  /** Default rendering: children rendered recursively, original spacing kept. */
  private gen(n: Node): string {
    if (n.childCount === 0) return n.text;
    let out = "";
    let pos = n.startIndex;
    for (const c of n.children as Node[]) {
      out += this.src.slice(pos, c.startIndex) + this.ex(c);
      pos = c.endIndex;
    }
    return (out + this.src.slice(pos, n.endIndex)).replace(/\s*\n\s*/g, " ");
  }

  private args(list: Node | null): string[] {
    if (!list) return [];
    const nodes = list.namedChildren as Node[];
    const out: string[] = [];
    for (let i = 0; i < nodes.length; i++) {
      // sort(v.begin(), v.end())  ->  sort(v)
      const a = this.methodCall(nodes[i]);
      const b = this.methodCall(nodes[i + 1] ?? null);
      if (a && b && /^c?begin$/.test(a.method) && /^c?end$/.test(b.method) && a.object === b.object) {
        out.push(a.object);
        i++;
      } else out.push(this.ex(nodes[i]));
    }
    return out;
  }

  private streamChain(n: Node, op: string): Node[] {
    const parts: Node[] = [];
    let cur: Node = n;
    while (cur.type === "binary_expression" && cur.childForFieldName("operator")?.text === op) {
      const right = cur.childForFieldName("right");
      const left = cur.childForFieldName("left");
      if (!right || !left) break;
      parts.unshift(right);
      cur = left;
    }
    parts.unshift(cur);
    return parts;
  }

  private ex(n: Node): string {
    switch (n.type) {
      case "null":
        return "null";
      case "number_literal":
        return /^0[xXbB]/.test(n.text) ? n.text : n.text.replace(/(?<=\d|\.)(u|l|ll|ul|ull|f|uz|z)$/i, "").replace(/'/g, "");
      case "qualified_identifier": {
        const scope = n.childForFieldName("scope");
        const name = n.childForFieldName("name");
        if (!name) return n.text;
        if (scope?.type === "template_type") return `${scope.text}.${this.ex(name)}`;
        return scope ? `${this.ex(scope)}.${this.ex(name)}` : this.ex(name);
      }
      case "template_function":
        return this.ex(n.childForFieldName("name") ?? n);
      case "template_type":
      case "primitive_type":
      case "sized_type_specifier":
      case "type_descriptor":
        return humanType(n.text) || n.text;
      case "field_expression": {
        const arg = n.childForFieldName("argument");
        const field = n.childForFieldName("field");
        if (!arg || !field) return n.text;
        return arg.type === "this" ? this.ex(field) : `${this.ex(arg)}.${this.ex(field)}`;
      }
      case "pointer_expression": {
        const arg = n.childForFieldName("argument");
        return arg ? this.ex(arg) : n.text;
      }
      case "parenthesized_expression": {
        const inner = n.namedChild(0);
        if (!inner) return n.text;
        const text = this.ex(inner);
        return /^[\w.]+$/.test(text) ? text : `(${text})`;
      }
      case "unary_expression": {
        const arg = n.childForFieldName("argument");
        const op = n.childForFieldName("operator")?.text;
        if (!arg) return n.text;
        if (op === "!" || op === "not") {
          const call = this.methodCall(arg);
          if (call && call.method === "empty" && call.args.length === 0) return `${call.object} is not empty`;
          const text = this.ex(arg);
          return `not ${/^[\w.()\[\]]+$/.test(text) || text.startsWith("(") ? text : `(${text})`}`;
        }
        return `${op}${this.ex(arg)}`;
      }
      case "binary_expression":
        return this.binary(n);
      case "conditional_expression": {
        const c = n.childForFieldName("condition");
        const a = n.childForFieldName("consequence");
        const b = n.childForFieldName("alternative");
        if (!c || !a || !b) return this.gen(n);
        return `${this.ex(a)} if ${this.unparen(this.ex(c))} else ${this.ex(b)}`;
      }
      case "call_expression":
        return this.call(n);
      case "new_expression": {
        const type = n.childForFieldName("type");
        const args = n.childForFieldName("arguments");
        const human = type ? humanType(type.text) || type.text : "?";
        const size = n.childForFieldName("declarator")?.namedChild(0);
        if (size) return `list of ${human} with ${this.ex(size)} items`;
        return `new ${human}(${this.args(args).join(", ")})`;
      }
      case "cast_expression": {
        const value = n.childForFieldName("value");
        const type = n.childForFieldName("type")?.text.trim() ?? "";
        if (!value) return n.text;
        // Converting to a number type changes the value, so it stays visible.
        return ARITHMETIC.test(type) ? `${humanType(type)}(${this.unparen(this.ex(value))})` : this.ex(value);
      }
      case "compound_literal_expression": {
        const type = n.childForFieldName("type");
        const value = n.childForFieldName("value");
        const args = value ? (value.namedChildren as Node[]).map((a) => this.ex(a)) : [];
        return `${type ? this.ex(type) : ""}(${args.join(", ")})`;
      }
      case "initializer_list": {
        const args = (n.namedChildren as Node[]).map((a) => this.ex(a));
        return args.length ? `(${args.join(", ")})` : "empty";
      }
      case "lambda_expression":
        return this.lambda(n);
      case "condition_clause":
        return this.unparen(this.gen(n));
      case "string_literal":
      case "raw_string_literal":
      case "char_literal":
      case "concatenated_string":
      case "comment":
        return n.text;
      case "&&":
        return "and";
      case "||":
        return "or";
      default:
        return this.gen(n);
    }
  }

  private binary(n: Node): string {
    const left = n.childForFieldName("left");
    const right = n.childForFieldName("right");
    const op = n.childForFieldName("operator")?.text ?? "";
    if (!left || !right) return this.gen(n);

    if (op === "<<" || op === ">>") {
      const chain = this.streamChain(n, op);
      const head = chain[0].text;
      if (op === "<<" && /^(cout|cerr|clog)$/.test(head)) {
        const items = chain
          .slice(1)
          .filter((c) => !/^(endl|flush|"\\n"|'\\n')$/.test(c.text))
          .map((c) => this.ex(c).replace(/^"(.*)\\n"$/, '"$1"'));
        return `${head === "cout" ? "print" : "print error"} ${items.join(", ") || "newline"}`;
      }
      if (op === ">>" && head === "cin") return `read ${chain.slice(1).map((c) => this.ex(c)).join(", ")}`;
    }

    if (op === "==" || op === "!=") {
      // m.find(k) != m.end()  ->  k in m
      for (const [a, b] of [[left, right], [right, left]] as const) {
        const end = this.methodCall(b);
        if (!end || !/^c?end$/.test(end.method)) continue;
        const find = this.methodCall(a);
        if (find && find.method === "find" && find.object === end.object && find.args.length === 1) {
          return `${this.ex(find.args[0])} ${op === "!=" ? "in" : "not in"} ${find.object}`;
        }
        if (a.type === "call_expression" && /(^|::)find$/.test(a.childForFieldName("function")?.text ?? "")) {
          const fargs = this.args(a.childForFieldName("arguments"));
          if (fargs.length === 2 && fargs[0] === end.object) return `${fargs[1]} ${op === "!=" ? "in" : "not in"} ${end.object}`;
        }
      }
      for (const [a, b] of [[left, right], [right, left]] as const) {
        if (b.type === "null" || b.text === "NULL") return `${this.ex(a)} ${op === "==" ? "is" : "is not"} null`;
      }
    }

    const word = op === "&&" ? "and" : op === "||" ? "or" : op;
    return `${this.ex(left)} ${word} ${this.ex(right)}`;
  }

  private call(n: Node): string {
    const fn = n.childForFieldName("function");
    const argList = n.childForFieldName("arguments");
    if (!fn) return this.gen(n);
    const args = this.args(argList);

    const m = this.methodCall(n);
    if (m) {
      const o = m.object;
      const none = args.length === 0;
      switch (m.method) {
        case "size":
        case "length":
          if (none) return `length(${o})`;
          break;
        case "empty":
          if (none) return `${o} is empty`;
          break;
        case "push_back":
        case "emplace_back":
          return `${o}.append(${args.join(", ")})`;
        case "push_front":
        case "emplace_front":
          return `${o}.prepend(${args.join(", ")})`;
        case "pop_back":
          if (none) return `${o}.remove_last()`;
          break;
        case "pop_front":
          if (none) return `${o}.remove_first()`;
          break;
        case "front":
          if (none) return `${o}.first`;
          break;
        case "back":
          if (none) return `${o}.last`;
          break;
        case "at":
          if (args.length === 1) return `${o}[${args[0]}]`;
          break;
        case "contains":
          if (args.length === 1) return `${args[0]} in ${o}`;
          break;
        case "emplace":
          return `${o}.insert(${args.join(", ")})`;
        case "erase":
          return `${o}.remove(${args.join(", ")})`;
        case "c_str":
        case "get":
        case "lock":
          if (none) return o;
          break;
      }
      return `${o}.${m.method}(${args.join(", ")})`;
    }

    if (fn.type === "template_function") {
      const name = fn.childForFieldName("name")?.text ?? "";
      const targ = fn.childForFieldName("arguments")?.namedChild(0);
      if ((name === "dynamic_cast" || name === "dynamic_pointer_cast") && targ && args.length === 1) {
        return `(${args[0]} as ${humanType(targ.text) || targ.text})`;
      }
      if (/_cast$/.test(name) && args.length === 1) {
        return targ && ARITHMETIC.test(targ.text.trim()) ? `${humanType(targ.text)}(${args[0]})` : args[0];
      }
    }

    const limits = /^numeric_limits<(.*)>::(\w+)$/.exec(fn.text.replace(/\s+/g, ""));
    if (limits && args.length === 0) {
      if (limits[2] === "infinity") return "infinity";
      const what = { max: "largest", min: "smallest", lowest: "lowest", epsilon: "smallest step of" }[limits[2]];
      if (what) return `${what} ${humanType(limits[1]) || limits[1]}`;
    }
    const name = this.ex(fn);
    const last = name.split(".").pop() ?? name;
    if ((last === "make_pair" || last === "make_tuple" || last === "tie") && args.length) return `(${args.join(", ")})`;
    if (last === "to_string" && args.length === 1) return `text(${args[0]})`;
    return `${name}(${args.join(", ")})`;
  }

  private lambda(n: Node): string {
    const decl = n.childForFieldName("declarator");
    const body = n.childForFieldName("body");
    const params = this.params(decl?.childForFieldName("parameters") ?? null);
    if (!body) return `function(${params})`;
    const stmts = (body.namedChildren as Node[]).filter((c) => c.type !== "comment");
    if (stmts.length === 1 && stmts[0].type === "return_statement") {
      const e = stmts[0].namedChild(0);
      return `(${params}) => ${e ? this.ex(e) : "nothing"}`;
    }
    const lines = this.capture(() => this.block(body, 0, false));
    return `function(${params}) { ${lines.join("; ")} }`;
  }
}

export function toPseudocode(declutteredSource: string): Rendered {
  const tree = parse(declutteredSource);
  return new Renderer(declutteredSource).render(tree.rootNode);
}
