import { declutter } from "./level1";
import { toPseudocode, type Rendered } from "./level2";

export { initParser } from "./parser";
export type { Rendered };

export type Level = 1 | 2 | 3;

/**
 * Deterministic simplification (levels 1 and 2). Level 3 is produced by the
 * language model in `outline.ts`; it is not handled here.
 */
export function simplify(source: string, level: 1 | 2): Rendered {
  const normalized = source.replace(/\r\n/g, "\n");
  const decluttered = declutter(normalized);
  if (level === 1) {
    const lineCount = decluttered.split("\n").length;
    return { text: decluttered, lineMap: Array.from({ length: lineCount }, (_, i) => i) };
  }
  // Level 1 keeps every line in place, so level 2's line numbers refer to the original file too.
  return toPseudocode(decluttered);
}
