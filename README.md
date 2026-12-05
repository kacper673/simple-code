# Simple Code

A VS Code extension that shows complex C++ in a simpler form, side by side with the original. The original file is never modified.

## Features

All screenshots are of the extension running in VS Code on the files in [`samples/`](samples).

**Pseudocode (level 2).** `std::vector<std::string>` becomes `list of string`, `while (!frontier.empty())` becomes `while frontier is not empty`, structured bindings become tuples. The view scrolls with the original.

![Level 2: pseudocode](docs/images/01-pseudocode.png)

**Declutter (level 1).** Still C++ and line for line with the original, but without `std::`, `const`, `const&` and `std::make_pair` noise.

![Level 1: decluttered C++](docs/images/02-declutter.png)

**Idioms (level 1+).** Iterator loops become range-for, `std::any_of` with a lambda becomes a plain loop, `auto [pos, inserted] = ...insert(...)` is spelled out one variable per line. Types and macros come from the included `inventory.h`.

![Level 1+: idioms written out](docs/images/03-idioms.png)

**Hover for the original.** Hovering a simplified line shows the source line it came from and the rules that changed it.

![Hover shows the original line and the rules applied](docs/images/04-hover.png)

**Lines shown as written.** Lines no rule could simplify (here a `#`-stringizing macro) get a coloured bar, are counted in the status bar (`L2 · 1 as written`), and can be jumped to.

![A line shown as written, marked in the gutter](docs/images/05-unsimplified.png)

**Peek a function.** `Ctrl+Alt+P` simplifies the selection, or the function around the cursor, in a peek window without opening the side view.

![Peek of the function under the cursor](docs/images/06-peek.png)

## Levels

| Level | What you see | How it is produced |
|---|---|---|
| 1. Declutter | Still C++, without namespace qualifiers, `const`/`noexcept`/attributes, `std::move`, non-numeric casts and smart-pointer wrappers. Lines match the original one to one. | Parser rules, offline |
| 1+. Idioms | Decluttered C++ with library idioms written out: iterator and index loops become range-for, `any_of`/`count_if`/`find_if`/`for_each`/`transform` with a lambda become plain loops, `auto [a, b] = pair` becomes one variable per line. | Parser rules, offline |
| 2. Pseudocode | Indentation-based pseudocode: `for each`, `k in map`, `list of int`, no pointers or type plumbing. | Parser rules, offline |
| 3. Outline | What each type and function is for and how the algorithm works. | Claude API; sends the file to Anthropic and needs an API key |

Levels 1, 1+ and 2 are deterministic: code the rules do not recognise is passed through unchanged rather than guessed at. Level 3 is a model's reading of the code and can be wrong.

### What the deterministic levels know

- **Other files.** Headers named by `#include "..."` are read (and the headers they include), so namespaces, type aliases, enums, class fields and macros declared there are known. `shop::Item` loses its qualifier, `ItemList items;` is shown as a list, and a binding of `counts_.insert(...)` is recognised as a pair because the header says `counts_` is a map. System headers (`<...>`) are not read.
- **Macros.** Uses of simple `#define` macros are replaced by their definition, including empty ones such as export markers and the `do { ... } while (0)` wrapper. Named constants (`#define MAX 100`) keep their name. Macros that use `#`/`##` or variadic arguments, are redefined, or are called across several lines are left as written.
- **Templates (level 2).** `template <typename T, int N>` reads `for any type T, value N: int`; `enable_if`, concepts and `requires` clauses read `requires T is integral and T is not bool`.

### Lines shown as written

A line that no rule could simplify is marked with a coloured bar in the simplified view, and the status bar counts them (`L2 · 3 as written`). "Simple Code: Go to Next Unsimplified Line" jumps between them. At level 2 these are statements and expressions without a rule (coroutines, fold expressions, inline assembly, parse errors) and macro uses that were not expanded; at levels 1 and 1+ they are constructs a rule matched but could not rewrite on one line, and unexpanded macro uses.

## Use

1. `npm install`, then `npm run build`.
2. Open this folder in VS Code and press F5 (launches a second VS Code window with the extension loaded and `samples/` open).
3. Open a `.cpp` file and click the wand button in the editor title bar, or press `Ctrl+Alt+S`.
4. Switch level with the `L1` / `L1+` / `L2` / `L3` buttons above the simplified view, or the status bar item.

The two panes scroll together, and the line under the cursor is highlighted in the other pane. Levels 1, 1+ and 2 update as you type.

In the simplified view:

- **Hover** a line to see the original lines it came from and the rules that produced it ("removed std::", "any_of shown as a loop").
- **Outline, breadcrumbs and folding** work in the pseudocode view: classes, functions, fields, enums and constants are listed, nested as in the code.
- **Export** from the `...` menu of the view or "Simple Code: Export Simplified View…": copy the text, copy it as Markdown together with the original, or save either to a file. "Simple Code: Copy Simplified View" is also in the view's context menu. The original file is never a valid save target.

Without opening the side view:

- **Peek** with `Ctrl+Alt+P` (or "Peek Simplified Selection or Function" in the editor context menu): shows the simplified form of the selected lines in a peek window under them. With nothing selected it takes the function or type around the cursor. It uses the level of the open view, otherwise `simpleCode.defaultLevel`; the outline level is replaced by pseudocode here, because it works on whole files. Hover and export work in the peeked text too.

For level 3, run "Simple Code: Set Anthropic API Key" once (stored in VS Code secret storage), or set `ANTHROPIC_API_KEY` before starting VS Code.

## Settings

- `simpleCode.defaultLevel`: level shown when the view opens: `1`, `1.5` (L1+), `2` or `3` (default 2).
- `simpleCode.syncScroll`: scroll both panes together (default on).
- `simpleCode.model`: Claude model for level 3 (default `claude-opus-5-5`).
- `simpleCode.markUnsimplified`: mark lines shown as written (default on).
- `simpleCode.followIncludes`: read `#include "..."` headers (default on).
- `simpleCode.includePaths`: extra directories to search for headers. The including file's directory, the workspace folder and its `include/` directory are always searched.

Each rule can be switched off on its own, for example to keep `const` visible:

| Setting (`simpleCode.rules.*`) | Rule | Levels |
|---|---|---|
| `stripNamespaces` | `std::string` to `string` | 1, 1+ |
| `dropConst` | remove `const`, `constexpr`, `volatile`, `mutable` | 1, 1+ |
| `dropSpecifiers` | remove `noexcept`, `override`, `final`, `explicit`, `inline`, attributes | 1, 1+ |
| `simplifyReferences` | `const T&` and `T&&` to `T` | 1, 1+ |
| `plainPointers` | `shared_ptr<T>` to `T*`, `make_unique` to `new` | 1, 1+ |
| `dropCasts` | remove `static_cast`/`const_cast` to non-number types | 1, 1+ |
| `dropMove` | remove `std::move`, `std::forward`, `std::as_const` | 1, 1+ |
| `dropThis` | `this->x` to `x` | 1, 1+ |
| `autoIterators` | `vector<T>::iterator` to `auto` | 1, 1+ |
| `expandMacros` | replace simple macro uses by their definition | 1, 1+, 2 |
| `rangeFor` | iterator and index loops to range-for | 1+ |
| `expandAlgorithms` | `<algorithm>` calls with a lambda to plain loops | 1+, 2 |
| `spellOutBindings` | `auto [a, b] = pair` to one variable per line | 1+ |

Level 2 always starts from fully decluttered code, so apart from the two rules marked above the switches do not change it.

## License

MIT, see [LICENSE](LICENSE).

## Development

- `npm test`: rule regression checks for levels 1, 1+ and 2, macros, templates, rule switches, header lookup, and the data behind hover, outline, peek and export.
- `npm run smoke`: opens the extension in an isolated VS Code instance and checks the side panel, level switching, scroll sync and live update.
- `npm run simplify -- samples/inventory.cpp 1.5 --map`: print a level (`1`, `1.5` or `2`) to the terminal with source line numbers; `!` marks lines shown as written. `--no-<rule>` switches a rule off (`--no-dropConst`), `-I <dir>` adds a header directory.

Layout: `src/engine/` is the editor-independent simplifier (`macros.ts`, `level1.ts`, `idioms.ts` for level 1+, `level2.ts`, `context.ts` for header lookup, `options.ts` for the rule switches, `views.ts` for symbols, selections and Markdown export), `src/outline.ts` is the Claude call, `src/extension.ts` is the VS Code side.

## Known limits

- Headers are read for names only, not compiled: system headers, include paths from a build system, and `#if` branches are not evaluated. A variable's type is looked up by name alone, so two variables with the same name and different types in different scopes can be confused; a rewrite that depends on a type (spelling out a binding) is only made for pair, tuple, map and set types.
- Macros are expanded on one line only, and not when they use `#`, `##` or variadic arguments. Template bodies are simplified like any other code, but template metaprogramming (partial specialisation tricks, SFINAE beyond `enable_if`) is shown as written.
- Level 1+ rewrites an algorithm call only when it is a whole statement in a block and the lambda is a single `return`; calls inside conditions are left alone. The algorithm names are matched without checking that they are the `std` ones.
- A peeked selection is a snapshot: it does not follow later edits to the file.
- Level 1 turns `shared_ptr<T>` into `T*` and drops `const`; it is for reading, not compiling. Both can be switched off.
