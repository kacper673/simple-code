/**
 * Level 3 — outline.
 *
 * Asks Claude to describe what the code does, block by block, instead of how.
 * Unlike levels 1 and 2 this is a model's reading of the code, so it can be
 * wrong; the view labels it as such.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Rendered } from "./engine";

const SYSTEM = `You explain C++ source files to programmers who are new to the language or to the codebase.

You will receive a file with every line prefixed by its line number. Write an outline of what the code does: the intent of each piece, not a restatement of its syntax. The reader can already see a line-by-line pseudocode translation elsewhere; what they lack is the "why" and the shape of the algorithm.

Format, which a program parses:
- Plain text, indentation of four spaces per nesting level. No Markdown, no code fences.
- Begin every line that describes specific code with a tag [L<number>] giving the first source line it covers, for example "[L42] Pop the closest unvisited node".
- Start with a section headed "DATA" listing each important type or data structure and what it represents and stores, one per line.
- Then a section headed "LOGIC" with one entry per function, in source order: a first line naming the function and stating its purpose in a sentence, then indented steps describing the algorithm in order. Name a well-known algorithm or pattern when the code implements one (for example "Dijkstra's shortest path with a min-heap").
- Merge trivial getters, setters and boilerplate into one line each, or leave them out.
- Mention non-obvious behaviour a newcomer would trip on: edge cases handled, early exits, mutation of arguments, error conditions.

Describe only what the code shows. If the purpose of something cannot be determined from this file alone, say so briefly instead of guessing.`;

export class OutlineRefused extends Error {}

export async function generateOutline(
  source: string,
  options: { apiKey: string; model: string; signal?: AbortSignal },
): Promise<Rendered> {
  const client = new Anthropic({ apiKey: options.apiKey });
  const numbered = source
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line, i) => `${i + 1}: ${line}`)
    .join("\n");

  const stream = client.beta.messages.stream(
    {
      model: options.model,
      max_tokens: 64000,
      output_config: { effort: "medium" },
      // If the primary model declines the request, the API retries it on a fallback model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content: numbered }],
    },
    { signal: options.signal },
  );
  const message = await stream.finalMessage();

  if (message.stop_reason === "refusal") {
    throw new OutlineRefused("The model declined to outline this file.");
  }
  const raw = message.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim();
  if (!raw) throw new Error("The model returned an empty outline.");
  const truncated = message.stop_reason === "max_tokens";
  return parseOutline(raw + (truncated ? "\n\n(outline cut off: the file is too large to outline in one pass)" : ""));
}

/** Strips the [L<n>] tags and turns them into a line map. */
export function parseOutline(raw: string): Rendered {
  const lines: string[] = [];
  const lineMap: number[] = [];
  let current = 0;
  for (const line of raw.split("\n")) {
    const m = /^(\s*)\[L(\d+)\]\s?(.*)$/.exec(line);
    if (m) {
      current = Math.max(0, Number(m[2]) - 1);
      lines.push(m[1] + m[3]);
    } else {
      lines.push(line);
    }
    lineMap.push(current);
  }
  return { text: lines.join("\n") + "\n", lineMap, fallbackLines: [], notes: {} };
}
