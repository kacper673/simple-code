import * as path from "path";
import * as vscode from "vscode";
import Anthropic from "@anthropic-ai/sdk";
import { collectContext, DEFAULT_RULES, fsIncludeHost, initParser, RULE_NAMES, simplify, type Level, type ProjectContext, type RuleOptions } from "./engine";
import { generateOutline, OutlineRefused } from "./outline";

const SCHEME = "simplecode";
const SECRET_KEY = "simpleCode.anthropicApiKey";
const LEVEL_NAMES: Record<Level, string> = {
  1: "Declutter",
  1.5: "Idioms",
  2: "Pseudocode",
  3: "Outline (AI)",
};

interface View {
  source: vscode.Uri;
  level: Level;
  text: string;
  /** lineMap[i] = source line shown by line i of the simplified view. */
  lineMap: number[];
  /** Lines of the simplified view that are shown as written. */
  fallbackLines: number[];
  /** Headers whose declarations were used for the current text. */
  headers: string[];
  /** Outline cache, valid while the source text is unchanged. */
  outline?: { sourceText: string; text: string; lineMap: number[] };
}

const views = new Map<string, View>();
const changed = new vscode.EventEmitter<vscode.Uri>();
let status: vscode.StatusBarItem;
let highlight: vscode.TextEditorDecorationType;
let unsimplified: vscode.TextEditorDecorationType;
let secrets: vscode.SecretStorage;

function viewUriFor(source: vscode.Uri): vscode.Uri {
  return vscode.Uri.from({
    scheme: SCHEME,
    path: `/${path.basename(source.path)} (simplified)`,
    query: source.toString(),
  });
}

function config() {
  return vscode.workspace.getConfiguration("simpleCode");
}

function isCpp(doc: vscode.TextDocument): boolean {
  return doc.languageId === "cpp" || doc.languageId === "c" || doc.languageId === "cuda-cpp";
}

function findEditor(uri: vscode.Uri): vscode.TextEditor | undefined {
  const key = uri.toString();
  return vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === key);
}

/** The view for an editor, whether the editor shows the source or the simplified text. */
function viewForEditor(editor: vscode.TextEditor | undefined): { view: View; uri: vscode.Uri; isSource: boolean } | undefined {
  if (!editor) return undefined;
  const uri = editor.document.uri;
  if (uri.scheme === SCHEME) {
    const view = views.get(uri.toString());
    return view && { view, uri, isSource: false };
  }
  const viewUri = viewUriFor(uri);
  const view = views.get(viewUri.toString());
  return view && { view, uri: viewUri, isSource: true };
}

function levelLabel(level: Level): string {
  return level === 1.5 ? "L1+" : `L${level}`;
}

function toLevel(value: unknown): Level {
  return value === 1 || value === 1.5 || value === 3 ? value : 2;
}

function rules(): RuleOptions {
  const out = { ...DEFAULT_RULES };
  for (const name of RULE_NAMES) out[name] = config().get<boolean>(`rules.${name}`, DEFAULT_RULES[name]);
  return out;
}

/** Names declared in the headers the source includes, or undefined when headers are not followed. */
function projectContext(doc: vscode.TextDocument): ProjectContext | undefined {
  if (doc.uri.scheme !== "file" || !config().get<boolean>("followIncludes", true)) return undefined;
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath;
  const dirs = config()
    .get<string[]>("includePaths", [])
    .map((p) => (path.isAbsolute(p) || !folder ? p : path.join(folder, p)));
  if (folder) dirs.push(folder, path.join(folder, "include"));
  // Prefer what is open in an editor, so unsaved header edits count.
  const open = (file: string) => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "file" && d.uri.fsPath === file)?.getText();
  try {
    return collectContext(doc.getText(), doc.uri.fsPath, fsIncludeHost(dirs, open));
  } catch {
    return undefined; // headers are a bonus; never fail the view because of one
  }
}

/** Marks the lines of a simplified view that no rule could simplify. */
function markUnsimplified(viewUri: vscode.Uri): void {
  const view = views.get(viewUri.toString());
  if (!view) return;
  const show = config().get<boolean>("markUnsimplified", true) && view.level !== 3;
  for (const editor of vscode.window.visibleTextEditors) {
    if (editor.document.uri.toString() !== viewUri.toString()) continue;
    const last = editor.document.lineCount - 1;
    const ranges = show ? view.fallbackLines.filter((l) => l <= last).map((l) => new vscode.Range(l, 0, l, 0)) : [];
    editor.setDecorations(unsimplified, ranges);
  }
}

async function nextUnsimplified(): Promise<void> {
  const target = viewForEditor(vscode.window.activeTextEditor);
  if (!target) return;
  const lines = target.view.fallbackLines;
  if (lines.length === 0) {
    void vscode.window.showInformationMessage("Simple Code: every line of this view was simplified by a rule.");
    return;
  }
  const editor = findEditor(target.uri);
  if (!editor) return;
  const from = target.isSource ? viewLineFor(target.view, editor.selection.active.line) : editor.selection.active.line;
  // Skip the rest of the block the cursor is in, then wrap around.
  let current = from;
  while (lines.includes(current + 1) && lines.includes(current)) current++;
  const line = lines.find((l) => l > current) ?? lines[0];
  const shown = await vscode.window.showTextDocument(editor.document, { viewColumn: editor.viewColumn, preserveFocus: false });
  shown.selection = new vscode.Selection(line, 0, line, 0);
  shown.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

// ---------------------------------------------------------------- rendering

async function render(viewUri: vscode.Uri, level: Level): Promise<void> {
  const view = views.get(viewUri.toString());
  if (!view) return;
  const sourceDoc = await vscode.workspace.openTextDocument(view.source);
  const sourceText = sourceDoc.getText();

  if (level === 3) {
    const result = await outline(view, sourceText);
    if (!result) return; // cancelled or failed; keep what is shown
    view.text = `// AI-written outline. It describes intent and may be wrong; check levels 1-2 for the exact logic.\n\n${result.text}`;
    view.lineMap = [0, 0, ...result.lineMap];
    view.fallbackLines = [];
  } else {
    try {
      const context = projectContext(sourceDoc);
      const result = simplify(sourceText, level, { rules: rules(), context });
      view.text = result.text;
      view.lineMap = result.lineMap;
      view.fallbackLines = result.fallbackLines;
      view.headers = context?.files ?? [];
    } catch (err) {
      void vscode.window.showErrorMessage(`Simple Code could not simplify this file: ${(err as Error).message}`);
      return;
    }
  }
  view.level = level;
  changed.fire(viewUri);

  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === viewUri.toString());
  const language = level === 1 || level === 1.5 ? "cpp" : "simplecode-pseudo";
  if (doc && doc.languageId !== language) await vscode.languages.setTextDocumentLanguage(doc, language);
  markUnsimplified(viewUri);
  updateStatus();
}

async function apiKey(): Promise<string | undefined> {
  const stored = (await secrets.get(SECRET_KEY)) ?? process.env.ANTHROPIC_API_KEY;
  if (stored) return stored;
  const choice = await vscode.window.showInformationMessage(
    "The outline level sends the file to the Claude API and needs an Anthropic API key.",
    "Enter API Key",
  );
  if (choice !== "Enter API Key") return undefined;
  return setApiKey();
}

async function setApiKey(): Promise<string | undefined> {
  const key = await vscode.window.showInputBox({
    title: "Anthropic API key",
    prompt: "Stored in VS Code's secret storage on this machine.",
    password: true,
    ignoreFocusOut: true,
  });
  if (!key) return undefined;
  await secrets.store(SECRET_KEY, key.trim());
  return key.trim();
}

async function outline(view: View, sourceText: string) {
  if (view.outline?.sourceText === sourceText) return view.outline;
  const key = await apiKey();
  if (!key) return undefined;
  const model = config().get<string>("model", "claude-opus-5-5");

  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "Simple Code: writing outline…", cancellable: true },
    async (_progress, token) => {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      try {
        const result = await generateOutline(sourceText, { apiKey: key, model, signal: abort.signal });
        view.outline = { sourceText, ...result };
        return view.outline;
      } catch (err) {
        if (token.isCancellationRequested) return undefined;
        let message: string;
        if (err instanceof OutlineRefused) message = err.message;
        else if (err instanceof Anthropic.AuthenticationError) message = "The Anthropic API key was rejected. Run “Simple Code: Set Anthropic API Key” to replace it.";
        else if (err instanceof Anthropic.RateLimitError) message = "The Claude API rate limit was hit. Try again in a moment.";
        else if (err instanceof Anthropic.APIError) message = `Claude API error ${err.status ?? ""}: ${err.message}`;
        else message = (err as Error).message;
        void vscode.window.showErrorMessage(`Simple Code outline failed. ${message}`);
        return undefined;
      }
    },
  );
}

// ---------------------------------------------------------------- commands

async function openView(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme === SCHEME) return;
  if (!isCpp(editor.document)) {
    void vscode.window.showWarningMessage("Simple Code currently understands C and C++ files only.");
    return;
  }
  const source = editor.document.uri;
  const viewUri = viewUriFor(source);
  const key = viewUri.toString();
  if (!views.has(key)) {
    views.set(key, { source, level: 2, text: "", lineMap: [], fallbackLines: [], headers: [] });
  }
  const level = toLevel(config().get<number>("defaultLevel", 2));
  // Open with a deterministic level first so the panel never sits empty waiting on the network.
  await render(viewUri, level === 3 ? 2 : level);
  const doc = await vscode.workspace.openTextDocument(viewUri);
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
  await render(viewUri, views.get(key)!.level); // applies the language now that the document exists
  if (level === 3) await render(viewUri, 3);
  syncScroll(editor, true);
}

async function setLevel(level?: Level): Promise<void> {
  const target = viewForEditor(vscode.window.activeTextEditor);
  if (!target) {
    await openView();
    return;
  }
  if (!level) {
    const pick = await vscode.window.showQuickPick(
      ([1, 1.5, 2, 3] as Level[]).map((l, i) => ({
        label: `${levelLabel(l)}: ${LEVEL_NAMES[l]}`,
        description: l === target.view.level ? "current" : undefined,
        detail: [
          "Still C++, minus namespaces, const, casts and smart-pointer noise. Lines match the original one to one.",
          "Decluttered C++ with library idioms written out: range-for loops, plain loops instead of <algorithm> calls with lambdas.",
          "Indentation-based pseudocode: for each, plain container operations, no pointers or type plumbing.",
          "What each function is for and how its algorithm works, written by Claude. Sends the file to the Claude API.",
        ][i],
        level: l,
      })),
      { title: "Simplification level" },
    );
    if (!pick) return;
    level = pick.level;
  }
  await render(target.uri, level);
  const sourceEditor = findEditor(target.view.source);
  if (sourceEditor) syncScroll(sourceEditor, true);
}

// ---------------------------------------------------------------- scroll and cursor sync

function reveal(editor: vscode.TextEditor, line: number): void {
  const clamped = Math.min(Math.max(line, 0), editor.document.lineCount - 1);
  editor.revealRange(new vscode.Range(clamped, 0, clamped, 0), vscode.TextEditorRevealType.AtTop);
}

/** First simplified line that shows `sourceLine` or anything after it. */
function viewLineFor(view: View, sourceLine: number): number {
  const i = view.lineMap.findIndex((l) => l >= sourceLine);
  return i === -1 ? view.lineMap.length - 1 : i;
}

/**
 * Scrolls the other pane to match `moved`. Only the focused pane leads: the pane we
 * scroll reports a scroll event too, and following that one would bounce back and forth.
 */
function syncScroll(moved: vscode.TextEditor, force = false): void {
  if (!config().get<boolean>("syncScroll", true)) return;
  const active = vscode.window.activeTextEditor;
  if (!force && active?.document.uri.toString() !== moved.document.uri.toString()) return;
  const target = viewForEditor(moved);
  const top = moved.visibleRanges[0]?.start.line;
  if (!target || top === undefined) return;
  if (target.isSource) {
    const other = findEditor(target.uri);
    if (other) reveal(other, viewLineFor(target.view, top));
  } else {
    const other = findEditor(target.view.source);
    if (other) reveal(other, target.view.lineMap[top] ?? 0);
  }
}

/** Highlights, in the other pane, the lines that correspond to the cursor line. */
function syncCursor(moved: vscode.TextEditor): void {
  const target = viewForEditor(moved);
  if (!target) return;
  const { view } = target;
  const line = moved.selection.active.line;
  const whole = (l: number) => new vscode.Range(l, 0, l, 0);
  if (target.isSource) {
    const other = findEditor(target.uri);
    if (!other) return;
    // The closest mapped source line at or before the cursor.
    let best = -1;
    for (const l of view.lineMap) if (l <= line && l > best) best = l;
    const ranges = view.lineMap.flatMap((l, i) => (l === best && other.document.lineAt(Math.min(i, other.document.lineCount - 1)).text.trim() ? [whole(i)] : []));
    other.setDecorations(highlight, ranges);
  } else {
    const other = findEditor(view.source);
    if (!other) return;
    const sourceLine = view.lineMap[line];
    other.setDecorations(highlight, sourceLine === undefined || !moved.document.lineAt(line).text.trim() ? [] : [whole(sourceLine)]);
  }
}

function updateStatus(): void {
  const target = viewForEditor(vscode.window.activeTextEditor);
  if (!target) return status.hide();
  const { view } = target;
  const marked = view.level === 3 ? 0 : view.fallbackLines.length;
  status.text = `$(wand) Simple Code: ${levelLabel(view.level)}${marked ? ` · ${marked} as written` : ""}`;
  const notes = [`${LEVEL_NAMES[view.level]} — click to change level`];
  if (marked) notes.push(`${marked} line${marked === 1 ? " is" : "s are"} shown as written because no rule matched (run “Simple Code: Go to Next Unsimplified Line”).`);
  if (view.level !== 3 && view.headers.length) notes.push(`Names read from ${view.headers.length} included header${view.headers.length === 1 ? "" : "s"}: ${view.headers.map((h) => path.basename(h)).join(", ")}`);
  status.tooltip = notes.join("\n");
  status.show();
}

// ---------------------------------------------------------------- activation

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  secrets = context.secrets;
  await initParser(context.asAbsolutePath("dist"));

  highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.rangeHighlightBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.rangeHighlightForeground"),
  });
  unsimplified = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderStyle: "solid",
    borderWidth: "0 0 0 2px",
    borderColor: new vscode.ThemeColor("editorWarning.foreground"),
    backgroundColor: new vscode.ThemeColor("diffEditor.unchangedCodeBackground"),
    overviewRulerColor: new vscode.ThemeColor("editorWarning.foreground"),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  });
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "simpleCode.setLevel";

  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  context.subscriptions.push(
    changed,
    status,
    highlight,
    unsimplified,
    vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => views.get(uri.toString())?.text ?? "",
    }),
    vscode.commands.registerCommand("simpleCode.open", openView),
    vscode.commands.registerCommand("simpleCode.setLevel", () => setLevel()),
    vscode.commands.registerCommand("simpleCode.level1", () => setLevel(1)),
    vscode.commands.registerCommand("simpleCode.level1plus", () => setLevel(1.5)),
    vscode.commands.registerCommand("simpleCode.level2", () => setLevel(2)),
    vscode.commands.registerCommand("simpleCode.nextUnsimplified", nextUnsimplified),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      for (const key of views.keys()) markUnsimplified(vscode.Uri.parse(key));
    }),
    // Rule switches and include paths change what levels 1-2 show.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("simpleCode")) return;
      for (const [key, view] of views) if (view.level !== 3) void render(vscode.Uri.parse(key), view.level);
    }),
    // A saved header can change what is known about the files that include it.
    vscode.workspace.onDidSaveTextDocument((doc) => {
      for (const [key, view] of views) {
        if (view.level !== 3 && view.headers.includes(doc.uri.fsPath)) void render(vscode.Uri.parse(key), view.level);
      }
    }),
    vscode.commands.registerCommand("simpleCode.level3", () => setLevel(3)),
    vscode.commands.registerCommand("simpleCode.setApiKey", async () => {
      if (await setApiKey()) void vscode.window.showInformationMessage("Simple Code: API key saved.");
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => syncScroll(e.textEditor)),
    vscode.window.onDidChangeTextEditorSelection((e) => syncCursor(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor(updateStatus),
    // Keep levels 1-2 live while the source is edited. The outline is only refreshed on request.
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.scheme === SCHEME) return markUnsimplified(e.document.uri); // new text has arrived
      const viewUri = viewUriFor(e.document.uri);
      const key = viewUri.toString();
      const view = views.get(key);
      if (!view || view.level === 3 || e.contentChanges.length === 0) return;
      clearTimeout(timers.get(key));
      timers.set(key, setTimeout(() => void render(viewUri, view.level), 300));
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme !== SCHEME) return;
      // setTextDocumentLanguage closes and reopens the document; only forget views that stay closed.
      setTimeout(() => {
        const key = doc.uri.toString();
        if (!vscode.workspace.textDocuments.some((d) => d.uri.toString() === key)) views.delete(key);
      }, 1000);
    }),
  );
}

export function deactivate(): void {}
