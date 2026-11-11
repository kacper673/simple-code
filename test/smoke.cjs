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
    log.push("PASS");
  } catch (err) {
    log.push(`FAIL: ${err.stack ?? err}`);
    throw err;
  } finally {
    if (report) fs.writeFileSync(report, log.join("\n") + "\n");
  }
};
