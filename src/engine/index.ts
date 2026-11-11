import { collectContext, summarize, type IncludeHost } from "./context";
import { rewriteIdioms } from "./idioms";
import { declutter } from "./level1";
import { toPseudocode, type Rendered } from "./level2";
import { expandMacros } from "./macros";
import { DEFAULT_RULES, emptyContext, mergeContext, type ProjectContext, type RuleOptions, type SimplifyOptions } from "./options";

export { initParser } from "./parser";
export { collectContext, summarize } from "./context";
export { fsIncludeHost } from "./host";
export { DEFAULT_RULES, RULE_NAMES } from "./options";
export type { IncludeHost, ProjectContext, Rendered, RuleOptions, SimplifyOptions };

/** 1 declutter, 1.5 idioms ("L1+"), 2 pseudocode, 3 outline (AI). */
export type Level = 1 | 1.5 | 2 | 3;
export type DeterministicLevel = 1 | 1.5 | 2;

/**
 * Deterministic simplification (levels 1, 1+ and 2). Level 3 is produced by the
 * language model in `outline.ts`; it is not handled here.
 *
 * The rule switches apply to levels 1 and 1+. Level 2 always starts from fully
 * decluttered code, because its rules are written against that form; of the
 * switches it only honours `expandMacros` and `expandAlgorithms`.
 */
export function simplify(source: string, level: DeterministicLevel, options: SimplifyOptions = {}): Rendered {
  const rules: RuleOptions = { ...DEFAULT_RULES, ...options.rules };
  const normalized = source.replace(/\r\n/g, "\n");

  // What this file declares itself takes precedence over what its headers declare.
  const context = mergeContext(summarize(normalized), options.context ?? emptyContext());

  const macros = rules.expandMacros
    ? expandMacros(normalized, options.context?.macros ?? [])
    : { text: normalized, skippedLines: [] as number[], expanded: new Set<string>(), skippedNames: new Set<string>() };

  if (level === 2) {
    const decluttered = declutter(macros.text, { rules: { ...DEFAULT_RULES, expandMacros: rules.expandMacros }, namespaces: context.namespaces });
    // Algorithm calls read better as loops in pseudocode too. Loops and bindings are left
    // to level 2's own rules ("for each (key, value) in map").
    const loops = rewriteIdioms(
      decluttered.text,
      { ...DEFAULT_RULES, rangeFor: false, spellOutBindings: false, expandAlgorithms: rules.expandAlgorithms },
      context,
      true,
    );
    const rendered = toPseudocode(loops.text, { context, expandedMacros: macros.expanded });
    // Level 1 keeps every line in place, so these line numbers refer to the original file.
    const lineMap = rendered.lineMap.map((l) => loops.lineMap[l] ?? 0);
    const unexpanded = new Set(macros.skippedLines);
    const fallback = new Set(rendered.fallbackLines);
    const shown = rendered.text.split("\n");
    const names = new RegExp(`\\b(${[...macros.skippedNames].join("|") || "(?!)"})\\b`);
    lineMap.forEach((src, i) => {
      if (unexpanded.has(src) && names.test(shown[i] ?? "")) fallback.add(i);
    });
    return { ...rendered, lineMap, fallbackLines: [...fallback].sort((x, y) => x - y) };
  }

  const decluttered = declutter(macros.text, { rules, namespaces: context.namespaces });
  const skipped = new Set([...macros.skippedLines, ...decluttered.skippedLines]);
  if (level === 1) {
    const lineCount = decluttered.text.split("\n").length;
    return {
      text: decluttered.text,
      lineMap: Array.from({ length: lineCount }, (_, i) => i),
      fallbackLines: [...skipped].sort((a, b) => a - b),
    };
  }
  const idioms = rewriteIdioms(decluttered.text, rules, context);
  return {
    text: idioms.text,
    lineMap: idioms.lineMap,
    fallbackLines: idioms.lineMap.flatMap((src, i) => (skipped.has(src) ? [i] : [])),
  };
}

/** `simplify` for a file on disk: reads the headers it includes first. */
export function simplifyFile(source: string, file: string, level: DeterministicLevel, host: IncludeHost, rules?: Partial<RuleOptions>): Rendered & { headers: string[] } {
  const context = collectContext(source, file, host);
  return { ...simplify(source, level, { rules, context }), headers: context.files };
}
