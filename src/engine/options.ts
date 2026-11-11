/** Switches for individual simplification rules. Every rule is on by default. */
export interface RuleOptions {
  /** `std::string` -> `string` */
  stripNamespaces: boolean;
  /** drop `const`, `constexpr`, `volatile`, `mutable` */
  dropConst: boolean;
  /** drop `noexcept`, `override`, `final`, `explicit`, `inline`, attributes */
  dropSpecifiers: boolean;
  /** `const T&` and `T&&` -> `T` */
  simplifyReferences: boolean;
  /** `shared_ptr<T>` -> `T*`, `make_unique<T>(...)` -> `new T(...)` */
  plainPointers: boolean;
  /** drop `static_cast`/`const_cast` to non-number types */
  dropCasts: boolean;
  /** drop `std::move`, `std::forward`, `std::as_const` */
  dropMove: boolean;
  /** `this->x` -> `x` */
  dropThis: boolean;
  /** `vector<T>::iterator` -> `auto` */
  autoIterators: boolean;
  /** replace uses of simple macros by their definition */
  expandMacros: boolean;
  /** (idioms level) iterator and index loops -> range-for */
  rangeFor: boolean;
  /** (idioms level) `for_each`/`any_of`/`find_if`/... with a lambda -> a plain loop */
  expandAlgorithms: boolean;
  /** (idioms level) `auto [a, b] = pair` -> one variable per line */
  spellOutBindings: boolean;
}

export const DEFAULT_RULES: RuleOptions = {
  stripNamespaces: true,
  dropConst: true,
  dropSpecifiers: true,
  simplifyReferences: true,
  plainPointers: true,
  dropCasts: true,
  dropMove: true,
  dropThis: true,
  autoIterators: true,
  expandMacros: true,
  rangeFor: true,
  expandAlgorithms: true,
  spellOutBindings: true,
};

export const RULE_NAMES = Object.keys(DEFAULT_RULES) as (keyof RuleOptions)[];

export interface MacroDef {
  name: string;
  /** Parameter names for a function-like macro; undefined for an object-like one. */
  params?: string[];
  body: string;
}

export type TypeKind = "class" | "enum";

/** What the simplifier knows about names declared in a file and the headers it includes. */
export interface ProjectContext {
  namespaces: string[];
  /** Declared class/struct/union/enum names. */
  types: Record<string, TypeKind>;
  /** `using Name = Type;` and `typedef Type Name;` */
  aliases: Record<string, string>;
  /** Declared type of class fields, globals, parameters and locals, by name (first declaration wins). */
  variables: Record<string, string>;
  macros: MacroDef[];
  /** Header files that were read, for display. */
  files: string[];
}

export function emptyContext(): ProjectContext {
  return { namespaces: [], types: {}, aliases: {}, variables: {}, macros: [], files: [] };
}

/** Adds `from` to `into`. Names already known to `into` keep their meaning. */
export function mergeContext(into: ProjectContext, from: ProjectContext): ProjectContext {
  for (const ns of from.namespaces) if (!into.namespaces.includes(ns)) into.namespaces.push(ns);
  for (const [k, v] of Object.entries(from.types)) if (!Object.hasOwn(into.types, k)) into.types[k] = v;
  for (const [k, v] of Object.entries(from.aliases)) if (!Object.hasOwn(into.aliases, k)) into.aliases[k] = v;
  for (const [k, v] of Object.entries(from.variables)) if (!Object.hasOwn(into.variables, k)) into.variables[k] = v;
  for (const m of from.macros) if (!into.macros.some((x) => x.name === m.name)) into.macros.push(m);
  for (const f of from.files) if (!into.files.includes(f)) into.files.push(f);
  return into;
}

/** What was done to a line, by zero-based line number. */
export type Notes = Map<number, string[]>;

export function addNote(notes: Notes, line: number, note: string): void {
  const list = notes.get(line);
  if (!list) notes.set(line, [note]);
  else if (!list.includes(note)) list.push(note);
}

export interface SimplifyOptions {
  rules?: Partial<RuleOptions>;
  /** Names collected from included headers, see `collectContext`. */
  context?: ProjectContext;
}
