// Usage: node test/run.mjs <file.cpp> [1|2]
// Prints the simplified output; with --map, prefixes each line with its source line number.
import { createRequire } from "module";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const { initParser, simplify } = require(join(dist, "engine.js"));

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const showMap = process.argv.includes("--map");
const file = args[0];
const level = Number(args[1] ?? 2);
if (!file) {
  console.error("usage: node test/run.mjs <file.cpp> [1|2] [--map]");
  process.exit(1);
}

await initParser(dist);
const { text, lineMap } = simplify(readFileSync(file, "utf8"), level);
if (showMap) {
  text.split("\n").forEach((l, i) => console.log(String((lineMap[i] ?? 0) + 1).padStart(4) + " | " + l));
} else {
  process.stdout.write(text);
}
