// Runs test/smoke.cjs inside the locally installed VS Code, using a throwaway
// profile so it does not touch (or get blocked by) your normal VS Code windows.
// Usage: npm run smoke
import { spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "simple-code-smoke-"));
const report = join(scratch, "report.txt");

const result = spawnSync(
  "code",
  [
    "--extensionDevelopmentPath=" + root,
    "--extensionTestsPath=" + join(root, "test", "smoke.cjs"),
    "--user-data-dir=" + join(scratch, "user"),
    "--extensions-dir=" + join(scratch, "ext"),
    "--disable-workspace-trust",
    "--skip-welcome",
    "--skip-release-notes",
    "--wait",
    join(root, "samples"),
  ],
  { shell: true, stdio: "inherit", env: { ...process.env, SIMPLE_CODE_SMOKE_REPORT: report }, timeout: 120000 },
);

let text = "";
try {
  text = readFileSync(report, "utf8");
} catch {
  text = "FAIL: VS Code did not produce a report (is the `code` command on PATH?)\n";
}
process.stdout.write(text);
try {
  rmSync(scratch, { recursive: true, force: true });
} catch {}
process.exitCode = text.includes("PASS") && result.status === 0 ? 0 : 1;
