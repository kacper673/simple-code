# Simple Code

A VS Code extension that shows complex C++ in a simpler form, side by side with the original. The original file is never modified.

## Levels

| Level | What you see | How it is produced |
|---|---|---|
| 1. Declutter | Still C++, without namespace qualifiers, `const`/`noexcept`/attributes, `std::move`, non-numeric casts and smart-pointer wrappers. Lines match the original one to one. | Parser rules, offline |
| 2. Pseudocode | Indentation-based pseudocode: `for each`, `k in map`, `list of int`, no pointers or type plumbing. | Parser rules, offline |
| 3. Outline | What each type and function is for and how the algorithm works. | Claude API; sends the file to Anthropic and needs an API key |

Levels 1 and 2 are deterministic: code the rules do not recognise is passed through unchanged rather than guessed at. Level 3 is a model's reading of the code and can be wrong.

## Use

1. `npm install`, then `npm run build`.
2. Open this folder in VS Code and press F5 (launches a second VS Code window with the extension loaded and `samples/` open).
3. Open a `.cpp` file and click the wand button in the editor title bar, or press `Ctrl+Alt+S`.
4. Switch level with the `L1` / `L2` / `L3` buttons above the simplified view, or the status bar item.

The two panes scroll together, and the line under the cursor is highlighted in the other pane. Levels 1 and 2 update as you type.

For level 3, run "Simple Code: Set Anthropic API Key" once (stored in VS Code secret storage), or set `ANTHROPIC_API_KEY` before starting VS Code.

## Settings

- `simpleCode.defaultLevel`: level shown when the view opens (default 2).
- `simpleCode.syncScroll`: scroll both panes together (default on).
- `simpleCode.model`: Claude model for level 3 (default `claude-opus-5-5`).

## Development

- `npm test`: rule regression checks for levels 1 and 2.
- `npm run smoke`: opens the extension in an isolated VS Code instance and checks the side panel, level switching, scroll sync and live update.
- `npm run simplify -- samples/graph.cpp 2 --map`: print a level to the terminal with source line numbers.

Layout: `src/engine/` is the editor-independent simplifier (`level1.ts`, `level2.ts`), `src/outline.ts` is the Claude call, `src/extension.ts` is the VS Code side.

## Known limits

- Single file only: types and functions from other files are not resolved, so a namespace is recognised by a built-in list plus the ones declared in the file.
- Macros and heavily templated code fall back to the original text.
- Level 1 turns `shared_ptr<T>` into `T*` and drops `const`; it is for reading, not compiling.
