/**
 * Level 1 — "declutter".
 *
 * Removes C++ noise (namespace qualifiers, const/noexcept/attributes, value casts,
 * std::move, smart-pointer wrappers) while keeping the code valid-looking C++.
 * Every edit stays within a single line, so the output has exactly the same line
 * count as the input and line N of the output corresponds to line N of the source.
 */
import { addNote, DEFAULT_RULES, type Notes, type RuleOptions } from "./options";
import { parse, walk, type Node } from "./parser";

interface Edit {
  start: number;
  end: number;
  text: string;
  /** What the edit does, for the reader. */
  label: string;
}

const KNOWN_NAMESPACES = [
  "std", "boost", "absl", "fmt", "chrono", "filesystem", "fs", "detail", "internal",
  "impl", "ranges", "views", "placeholders", "this_thread", "literals", "pmr",
];

const DROPPED_QUALIFIERS = new Set([
  "const", "constexpr", "consteval", "constinit", "volatile", "mutable", "restrict", "__restrict",
]);
const DROPPED_STORAGE = new Set(["inline", "register"]);
const DROPPED_NODE_TYPES = new Set([
  "noexcept", "throw_specifier", "virtual_specifier", "explicit_function_specifier",
  "attribute_declaration", "attribute_specifier", "ms_declspec_modifier", "alignas_qualifier",
]);
const SMART_POINTERS = new Set(["shared_ptr", "unique_ptr", "weak_ptr", "scoped_ptr", "intrusive_ptr"]);
const MAKE_POINTER = new Set(["make_shared", "make_unique"]);
const VALUE_CASTS = new Set(["static_cast", "const_cast"]);
export const ARITHMETIC =
  /^((un)?signed |short |long )*(bool|char|short|int|long|float|double|size_t|ssize_t|ptrdiff_t|u?int(_fast|_least)?\d+_t|u?intptr_t|u?intmax_t|wchar_t|char\d+_t|unsigned|signed)$/;
const SIMPLE_ARG = new Set([
  "identifier", "field_expression", "call_expression", "subscript_expression", "number_literal",
  "string_literal", "char_literal", "parenthesized_expression", "qualified_identifier", "this",
  "true", "false", "null",
]);
const REF_OWNERS = new Set([
  "parameter_declaration", "optional_parameter_declaration", "declaration", "for_range_loop",
  "field_declaration", "function_definition",
]);

/** Name of a callee/type with qualifiers and template arguments stripped. */
function baseName(node: Node | null): string {
  if (!node) return "";
  if (node.type === "qualified_identifier") return baseName(node.childForFieldName("name"));
  if (node.type === "template_function" || node.type === "template_type") {
    return baseName(node.childForFieldName("name"));
  }
  return node.text;
}

function isStdQualified(node: Node | null): boolean {
  return node?.type === "qualified_identifier" && node.childForFieldName("scope")?.text === "std";
}

export interface Decluttered {
  text: string;
  /** Zero-based lines where a rule applied but was not carried out, because the construct spans lines. */
  skippedLines: number[];
  /** What was changed on each line. */
  notes: Notes;
}

export interface DeclutterOptions {
  rules?: RuleOptions;
  /** Namespaces declared in other files. */
  namespaces?: string[];
}

export function declutter(source: string, options: DeclutterOptions = {}): Decluttered {
  const rules = options.rules ?? DEFAULT_RULES;
  const tree = parse(source);
  try {
    return declutterTree(source, tree.rootNode, rules, options.namespaces ?? []);
  } finally {
    tree.delete();
  }
}

function declutterTree(source: string, root: Node, rules: RuleOptions, extraNamespaces: string[]): Decluttered {
  const edits: Edit[] = [];
  const skipped = new Set<number>();
  /** A rule matched `n` but cannot rewrite it without changing the line count. */
  const skip = (n: Node) => {
    for (let row = n.startPosition.row; row <= n.endPosition.row; row++) skipped.add(row);
  };

  const namespaces = new Set([...KNOWN_NAMESPACES, ...extraNamespaces]);
  const usesStd = /\busing\s+namespace\s+std\b/.test(source);
  walk(root, (n) => {
    if (n.type === "namespace_definition") {
      const name = n.childForFieldName("name");
      if (name) name.text.split("::").forEach((part) => namespaces.add(part));
    } else if (n.type === "namespace_alias_definition") {
      const name = n.childForFieldName("name") ?? n.namedChild(0);
      if (name) namespaces.add(name.text);
    }
  });

  /** Delete a token together with the whitespace that separated it from its neighbour. */
  const removeToken = (n: Node, label = `removed ${n.text}`) => {
    let { startIndex: start, endIndex: end } = n;
    if (/[ \t]/.test(source[end] ?? "")) {
      while (/[ \t]/.test(source[end] ?? "")) end++;
    } else {
      let s = start;
      while (s > 0 && /[ \t]/.test(source[s - 1])) s--;
      // Never eat a line's indentation.
      if (s > 0 && source[s - 1] !== "\n") start = s;
    }
    edits.push({ start, end, text: "", label });
  };
  const remove = (start: number, end: number, label: string) => edits.push({ start, end, text: "", label });
  const replace = (start: number, end: number, text: string, label: string) => edits.push({ start, end, text, label });

  walk(root, (n) => {
    switch (n.type) {
      case "type_qualifier":
        if (rules.dropConst && DROPPED_QUALIFIERS.has(n.text)) removeToken(n);
        return;
      case "storage_class_specifier":
        if (rules.dropSpecifiers && DROPPED_STORAGE.has(n.text)) removeToken(n);
        return;
      case "qualified_identifier": {
        const outermost = n.parent?.type !== "qualified_identifier";
        if (rules.autoIterators && outermost && /::(const_)?(reverse_)?iterator$/.test(n.text)) {
          // vector<Foo>::const_iterator  ->  auto
          const target = n.parent?.type === "dependent_type" ? n.parent : n;
          if (target.text.includes("\n")) skip(target);
          else replace(target.startIndex, target.endIndex, "auto", "iterator type shown as auto");
          return;
        }
        if (!rules.stripNamespaces) return;
        const scope = n.childForFieldName("scope");
        const name = n.childForFieldName("name");
        if (!name) return;
        if (!scope) {
          remove(n.startIndex, name.startIndex, "removed leading ::");
        } else if (scope.type === "namespace_identifier" && namespaces.has(scope.text)) {
          remove(scope.startIndex, name.startIndex, `removed ${scope.text}::`);
        }
        return;
      }
      case "dependent_type": {
        const kw = n.child(0);
        if (rules.dropSpecifiers && kw?.type === "typename") removeToken(kw);
        return;
      }
      case "template_type": {
        // shared_ptr<Foo>  ->  Foo*
        if (!rules.plainPointers || !SMART_POINTERS.has(baseName(n))) return;
        const args = n.childForFieldName("arguments");
        const first = args?.namedChild(0);
        if (!args || !first) return;
        if (n.text.includes("\n")) return skip(n);
        const pointer = `${baseName(n)}<T> shown as T*`;
        remove(n.startIndex, first.startIndex, pointer);
        replace(first.endIndex, n.endIndex, "*", pointer);
        return;
      }
      case "field_expression": {
        // this->x  ->  x
        const arg = n.childForFieldName("argument");
        const field = n.childForFieldName("field");
        if (rules.dropThis && arg?.type === "this" && field) remove(n.startIndex, field.startIndex, "removed this->");
        return;
      }
      case "reference_declarator":
      case "abstract_reference_declarator": {
        const amp = n.child(0);
        if (!amp || !rules.simplifyReferences) return;
        let owner: Node | null = n.parent;
        while (owner && !REF_OWNERS.has(owner.type)) owner = owner.parent;
        const isConst = !!owner?.children.some((c) => c?.type === "type_qualifier" && c.text === "const");
        // const T& is just "a T"; T&& is move plumbing. A plain T& is kept: it means "modified in place".
        if (amp.type === "&&" || (amp.type === "&" && isConst)) {
          // "T& x", "T &x" and "T & x" must all become "T x": keep exactly one separator.
          const spaceBefore = /[ \t]/.test(source[amp.startIndex - 1] ?? "");
          const spaceAfter = /[ \t]/.test(source[amp.endIndex] ?? "");
          const nextIsWord = /\w/.test(source[amp.endIndex] ?? "");
          const label = amp.type === "&&" ? "T&& shown as T" : "const T& shown as T";
          if (spaceBefore && spaceAfter) removeToken(amp, label);
          else replace(amp.startIndex, amp.endIndex, !spaceBefore && !spaceAfter && nextIsWord ? " " : "", label);
        }
        return;
      }
      case "call_expression": {
        const fn = n.childForFieldName("function");
        const args = n.childForFieldName("arguments");
        if (!fn || !args || args.type !== "argument_list") return;
        const name = baseName(fn);
        const only = args.namedChildCount === 1 ? args.namedChild(0) : null;

        if (MAKE_POINTER.has(name)) {
          // make_shared<Foo>(a, b)  ->  new Foo(a, b)
          const tf = fn.type === "qualified_identifier" ? fn.childForFieldName("name") : fn;
          const targ = tf?.childForFieldName("arguments")?.namedChild(0);
          if (!targ || !rules.plainPointers) return;
          if (source.slice(n.startIndex, args.startIndex).includes("\n")) return skip(n);
          replace(n.startIndex, targ.startIndex, "new ", `${name} shown as new`);
          remove(targ.endIndex, args.startIndex, `${name} shown as new`);
          return;
        }

        // A cast to a number type changes the value (3.7 -> 3), so it is logic and stays.
        const castTarget = fn.type === "template_function" ? fn.childForFieldName("arguments")?.namedChild(0)?.text ?? "" : "";
        const isCast = rules.dropCasts && fn.type === "template_function" && VALUE_CASTS.has(name) && !ARITHMETIC.test(castTarget.trim());
        const isMove =
          rules.dropMove &&
          (name === "move" || name === "forward" || name === "as_const") &&
          (isStdQualified(fn) || (usesStd && fn.type !== "field_expression"));
        if ((isCast || isMove) && only) {
          if (source.slice(n.startIndex, only.startIndex).includes("\n") || source.slice(only.endIndex, n.endIndex).includes("\n")) return skip(n);
          if (SIMPLE_ARG.has(only.type)) {
            remove(n.startIndex, only.startIndex, `removed ${name}`);
            remove(only.endIndex, n.endIndex, `removed ${name}`);
          } else {
            remove(n.startIndex, args.startIndex, `removed ${name}`); // keep the parentheses for precedence
          }
        }
        return;
      }
      default:
        if (rules.dropSpecifiers && DROPPED_NODE_TYPES.has(n.type)) {
          if (n.text.includes("\n")) skip(n);
          else removeToken(n, `removed ${n.type.startsWith("attribute") ? "attribute" : n.type === "noexcept" ? "noexcept" : n.type === "throw_specifier" ? "throw()" : n.text}`);
        }
    }
  });

  const notes: Notes = new Map();
  return { text: applyEdits(source, edits, notes), skippedLines: [...skipped].sort((a, b) => a - b), notes };
}

function applyEdits(source: string, edits: Edit[], notes: Notes): string {
  let line = 0;
  let counted = 0;
  // Earliest first; when two edits start together the longer one wins.
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let pos = 0;
  for (const e of edits) {
    if (e.start < pos) {
      // Overlaps an edit already applied. Two neighbouring deletions may both claim the
      // whitespace between them ("noexcept override;"): keep the part not yet deleted.
      const sharedGap = e.text === "" && e.end > pos && /^[ \t]*$/.test(source.slice(e.start, pos));
      if (!sharedGap) continue;
      e.start = pos;
    }
    if (source.slice(e.start, e.end).includes("\n")) continue; // keep line count stable
    out += source.slice(pos, e.start) + e.text;
    pos = e.end;
    for (; counted < e.start; counted++) if (source[counted] === "\n") line++;
    addNote(notes, line, e.label);
    // A deleted trailing keyword must not leave "f() ;" behind.
    if (e.text === "" && /[;),]/.test(source[pos] ?? "") && /\S[ \t]+$/.test(out)) out = out.trimEnd();
  }
  return out + source.slice(pos);
}
