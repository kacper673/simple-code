import * as path from "path";
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";

export type { Node, Tree };

let parser: Parser | undefined;

/** Loads the tree-sitter runtime and the C++ grammar from `wasmDir`. Safe to call repeatedly. */
export async function initParser(wasmDir: string): Promise<void> {
  if (parser) return;
  await Parser.init({
    locateFile: (name: string) => path.join(wasmDir, name),
  });
  const cpp = await Language.load(path.join(wasmDir, "tree-sitter-cpp.wasm"));
  const p = new Parser();
  p.setLanguage(cpp);
  parser = p;
}

export function parse(source: string): Tree {
  if (!parser) throw new Error("initParser() must be called before parse()");
  const tree = parser.parse(source);
  if (!tree) throw new Error("C++ parser returned no tree");
  return tree;
}

/** Depth-first visit of every node in the tree. */
export function walk(node: Node, visit: (n: Node) => void): void {
  visit(node);
  for (const child of node.children) {
    if (child) walk(child, visit);
  }
}
