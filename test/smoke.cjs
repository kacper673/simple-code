// End-to-end smoke test, run inside a VS Code extension host by test/smoke.mjs.
// Opens a sample, opens the simplified view, switches levels, and checks what is shown.
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vscode = require("vscode");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(what, fn, timeout = 10000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const viewDoc = () => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "simplecode");
const viewEditor = () => vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === "simplecode");

exports.run = async function run() {
  const log = [];
  const report = process.env.SIMPLE_CODE_SMOKE_REPORT;
  try {
    const sample = path.join(__dirname, "..", "samples", "graph.cpp");
    const source = await vscode.workspace.openTextDocument(sample);
    const sourceEditor = await vscode.window.showTextDocument(source, vscode.ViewColumn.One);
    assert.equal(source.languageId, "cpp");

    await vscode.commands.executeCommand("simpleCode.open");
    const editor = await waitFor("simplified editor", viewEditor);
    await waitFor("pseudocode text", () => viewDoc()?.getText().includes("function Graph.shortestPath"));
    await waitFor("pseudocode language", () => viewDoc()?.languageId === "simplecode-pseudo");
    assert.notEqual(editor.viewColumn, sourceEditor.viewColumn, "view opens beside the source");
    assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), source.uri.toString(), "focus stays on the source");
    log.push("level 2 opens beside the source as pseudocode");

    // Source edits are never written by the extension.
    assert.equal(source.isDirty, false);
    assert.equal(fs.readFileSync(sample, "utf8").replace(/\r\n/g, "\n"), source.getText().replace(/\r\n/g, "\n"));

    // Switch to level 1 from the source editor.
    await vscode.commands.executeCommand("simpleCode.level1");
    await waitFor("level 1 text", () => viewDoc()?.getText().includes("void Graph::connect(string from, string to, double weight) {"));
    await waitFor("cpp language", () => viewDoc()?.languageId === "cpp");
    assert.equal(viewDoc().lineCount, source.lineCount, "level 1 keeps the line count");
    log.push("level 1 shows decluttered C++ with matching line count");

    // Scroll sync: scroll the source, the view follows (level 1 is line for line).
    await vscode.window.showTextDocument(source, vscode.ViewColumn.One);
    vscode.window.activeTextEditor.revealRange(new vscode.Range(120, 0, 120, 0), vscode.TextEditorRevealType.AtTop);
    await waitFor("view to follow scroll", () => {
      const top = viewEditor()?.visibleRanges[0]?.start.line;
      return top !== undefined && top > 60;
    });
    log.push(`scroll sync: source at 120, view at ${viewEditor().visibleRanges[0].start.line}`);

    // Live update: an (unsaved) edit to the source re-renders the view.
    await vscode.window.activeTextEditor.edit((b) => b.insert(new vscode.Position(0, 0), "void brandNewFunction(const std::string& s);\n"));
    await waitFor("live update", () => viewDoc()?.getText().startsWith("void brandNewFunction(string s);"));
    log.push("editing the source updates the view");

    await vscode.commands.executeCommand("simpleCode.level2");
    await waitFor("back to level 2", () => viewDoc()?.getText().includes("function brandNewFunction(s: string)"));
    log.push("switching back to level 2 works");

    await vscode.commands.executeCommand("workbench.action.files.revert");

    // A file with a header: level 1+ rewrites idioms, using what inventory.h declares.
    const inventory = await vscode.workspace.openTextDocument(path.join(__dirname, "..", "samples", "inventory.cpp"));
    await vscode.window.showTextDocument(inventory, vscode.ViewColumn.One);
    const inventoryView = () => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "simplecode" && d.uri.path.includes("inventory.cpp"));
    await vscode.commands.executeCommand("simpleCode.open");
    await waitFor("inventory pseudocode", () => inventoryView()?.getText().includes("cheap = empty list of Item"));
    log.push("level 2 knows the alias and enum declared in the included header");
    await vscode.commands.executeCommand("simpleCode.level1plus");
    await waitFor("level 1+ text", () => inventoryView()?.getText().includes("for (auto& item : items_) {"));
    assert.ok(inventoryView().getText().includes("auto result = counts_.insert({item.name, item.quantity});"), "binding spelled out using the header's field type");
    await waitFor("cpp language for level 1+", () => inventoryView()?.languageId === "cpp");
    log.push("level 1+ shows loops instead of iterator and <algorithm> idioms");

    // Rule switches re-render the open view.
    const settings = vscode.workspace.getConfiguration("simpleCode");
    await settings.update("rules.rangeFor", false, vscode.ConfigurationTarget.Global);
    await waitFor("rangeFor off", () => inventoryView()?.getText().includes("for (auto it = items_.begin(); it != items_.end(); ++it) {"));
    await settings.update("rules.rangeFor", undefined, vscode.ConfigurationTarget.Global);
    await waitFor("rangeFor on again", () => inventoryView()?.getText().includes("for (auto& item : items_) {"));
    log.push("switching a rule off and on re-renders the view");

    // The one macro use that cannot be expanded is reachable as an unsimplified line.
    await vscode.commands.executeCommand("simpleCode.nextUnsimplified");
    await waitFor("jump to unsimplified line", () => {
      const active = vscode.window.activeTextEditor;
      return active?.document.uri.scheme === "simplecode" && active.document.lineAt(active.selection.active.line).text.includes("STR(negative)");
    });
    log.push("unsimplified lines are tracked and can be jumped to");

    // Hover: the original line and the rules that changed it.
    const lineWith = (doc, text) => doc.getText().split("\n").findIndex((l) => l.includes(text));
    const hoverText = async (doc, text) => {
      const hovers = await vscode.commands.executeCommand("vscode.executeHoverProvider", doc.uri, new vscode.Position(lineWith(doc, text), 8));
      return hovers.flatMap((h) => h.contents.map((c) => c.value ?? String(c))).join("\n");
    };
    const hover = await hoverText(inventoryView(), "for (auto& item : items_) {");
    assert.ok(hover.includes("ItemList::const_iterator it = items_.begin()"), "hover shows the original line");
    assert.ok(hover.includes("iterator loop shown as range-for"), "hover names the rule");
    log.push("hover shows the original and the rules applied");

    // Outline of the pseudocode view.
    await vscode.commands.executeCommand("simpleCode.level2");
    await waitFor("pseudocode again", () => inventoryView()?.languageId === "simplecode-pseudo");
    const symbols = await waitFor("document symbols", async () => {
      const found = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", inventoryView().uri);
      return found?.length ? found : undefined;
    });
    assert.deepEqual(symbols.map((s) => s.name), ["clamp_stock", "scaled", "Inventory.add", "Inventory.total", "anyToys", "report"]);
    log.push("the pseudocode view has an outline");

    // Copy, and peek the function under the cursor.
    await vscode.commands.executeCommand("simpleCode.copy");
    assert.equal(await vscode.env.clipboard.readText(), inventoryView().getText());
    const inventoryEditor = await vscode.window.showTextDocument(inventory, vscode.ViewColumn.One);
    const inTotal = lineWith(inventory, "double sum = 0.0;");
    inventoryEditor.selection = new vscode.Selection(inTotal, 4, inTotal, 4);
    await vscode.commands.executeCommand("simpleCode.simplifySelection");
    const peeked = await waitFor("peeked function", () => vscode.workspace.textDocuments.find((d) => d.uri.scheme === "simplecode" && d.uri.path.includes(" lines ")));
    assert.ok(peeked.getText().startsWith("function Inventory.total() -> float:"), "peek shows only the function around the cursor");
    assert.ok(!peeked.getText().includes("anyToys"));
    log.push("copy and peek-selection work");
    log.push("PASS");
  } catch (err) {
    log.push(`FAIL: ${err.stack ?? err}`);
    throw err;
  } finally {
    if (report) fs.writeFileSync(report, log.join("\n") + "\n");
  }
};
