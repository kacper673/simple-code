// Usage: node test/run.mjs <file.cpp> [1|1.5|2] [--map] [--no-<rule> ...] [-I <dir> ...]
// Prints the simplified output. Headers named by #include "..." are read from disk.
//   --map         prefix each line with its source line number; "!" marks lines shown as written
//   --no-<rule>   turn one rule off, for example --no-dropConst
import { createRequire } from "module";
import { readFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const { initParser, simplifyFile, fsIncludeHost, RULE_NAMES } = require(join(dist, "engine.js"));

const positional = [];
const includePaths = [];
const rules = {};
let showMap = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--map") showMap = true;
  else if (a === "-I") includePaths.push(resolve(argv[++i] ?? "."));
  else if (a.startsWith("--no-")) {
    const rule = a.slice(5);
    if (!RULE_NAMES.includes(rule)) {
      console.error(`unknown rule "${rule}". Rules: ${RULE_NAMES.join(", ")}`);
      process.exit(1);
    }
    rules[rule] = false;
  } else positional.push(a);
}
const file = positional[0];
const level = Number(positional[1] ?? 2);
if (!file || ![1, 1.5, 2].includes(level)) {
  console.error("usage: node test/run.mjs <file.cpp> [1|1.5|2] [--map] [--no-<rule> ...] [-I <dir> ...]");
  process.exit(1);
}

await initParser(dist);
const path = resolve(file);
const { text, lineMap, fallbackLines } = simplifyFile(readFileSync(path, "utf8"), path, level, fsIncludeHost(includePaths), rules);
if (showMap) {
  const marked = new Set(fallbackLines);
  text.split("\n").forEach((l, i) => console.log(String((lineMap[i] ?? 0) + 1).padStart(4) + (marked.has(i) ? " ! " : " | ") + l));
} else {
  process.stdout.write(text);
}
