/**
 * Cross-file awareness.
 *
 * `summarize` lists the names one file declares; `collectContext` follows its
 * `#include "..."` lines and merges what the headers declare, so the simplifier knows
 * about namespaces, types, aliases, fields and macros that live in other files.
 */
import { parseDefines } from "./macros";
import { emptyContext, mergeContext, type ProjectContext } from "./options";
import { parse, walk, type Node } from "./parser";

const MAX_DEPTH = 6;
const MAX_FILES = 200;

/** How the engine reaches other files. It never touches the file system itself. */
export interface IncludeHost {
  /** Absolute path of `include` as written in `fromFile`, or undefined if it cannot be found. */
  resolve(include: string, fromFile: string): string | undefined;
  /** Text of the file, or undefined if it cannot be read. */
  read(file: string): string | undefined;
}

interface Summary {
  context: ProjectContext;
  includes: string[];
}

function declaredName(d: Node | null): string {
  let cur = d;
  while (cur) {
    if (cur.type === "identifier" || cur.type === "field_identifier") return cur.text;
    if (cur.type === "function_declarator" || cur.type === "structured_binding_declarator") return "";
    cur = cur.childForFieldName("declarator") ?? (cur.namedChildren as Node[]).find((c) => /declarator|identifier/.test(c.type)) ?? null;
  }
  return "";
}

function summarizeTree(source: string): Summary {
  const context = emptyContext();
  const includes: string[] = [];
  const tree = parse(source);
  try {
    walk(tree.rootNode, (n) => {
      switch (n.type) {
        case "preproc_include": {
          const target = n.childForFieldName("path");
          if (target?.type === "string_literal") includes.push(target.text.slice(1, -1));
          return;
        }
        case "namespace_definition": {
          const name = n.childForFieldName("name");
          if (name) for (const part of name.text.split("::")) if (!context.namespaces.includes(part)) context.namespaces.push(part);
          return;
        }
        case "namespace_alias_definition": {
          const name = n.childForFieldName("name") ?? n.namedChild(0);
          if (name && !context.namespaces.includes(name.text)) context.namespaces.push(name.text);
          return;
        }
        case "class_specifier":
        case "struct_specifier":
        case "union_specifier":
        case "enum_specifier": {
          const name = n.childForFieldName("name");
          if (name?.type === "type_identifier" && n.childForFieldName("body")) {
            context.types[name.text] ??= n.type === "enum_specifier" ? "enum" : "class";
          }
          return;
        }
        case "alias_declaration":
        case "type_definition": {
          const name = n.childForFieldName("name") ?? n.childForFieldName("declarator");
          const type = n.childForFieldName("type");
          if (name?.type === "type_identifier" && type && !type.childForFieldName("body")) {
            context.aliases[name.text] ??= type.text.replace(/\s+/g, " ");
          }
          return;
        }
        case "field_declaration":
        case "declaration":
        case "parameter_declaration":
        case "optional_parameter_declaration": {
          const type = n.childForFieldName("type");
          if (!type || type.type === "placeholder_type_specifier") return;
          for (const d of n.childrenForFieldName("declarator") as Node[]) {
            const name = declaredName(d);
            if (name) context.variables[name] ??= type.text.replace(/\s+/g, " ");
          }
          return;
        }
      }
    });
  } finally {
    tree.delete();
  }
  context.macros = parseDefines(source);
  return { context, includes };
}

/** Names declared in one file. */
export function summarize(source: string): ProjectContext {
  return summarizeTree(source).context;
}

// Headers rarely change between two renders; keep the last summary of each.
const cache = new Map<string, { text: string; summary: Summary }>();

/** Names declared in the headers that `source` includes, directly or through other headers. */
export function collectContext(source: string, file: string, host: IncludeHost): ProjectContext {
  const context = emptyContext();
  const visited = new Set<string>([file]);
  const visit = (includes: string[], from: string, depth: number) => {
    for (const include of includes) {
      if (visited.size > MAX_FILES) return;
      const target = host.resolve(include, from);
      if (!target || visited.has(target)) continue;
      visited.add(target);
      const text = host.read(target)?.replace(/\r\n/g, "\n");
      if (text === undefined) continue;
      let entry = cache.get(target);
      if (!entry || entry.text !== text) {
        entry = { text, summary: summarizeTree(text) };
        cache.set(target, entry);
      }
      mergeContext(context, entry.summary.context);
      context.files.push(target);
      if (depth < MAX_DEPTH) visit(entry.summary.includes, target, depth + 1);
    }
  };
  visit(summarizeTree(source.replace(/\r\n/g, "\n")).includes, file, 1);
  return context;
}
