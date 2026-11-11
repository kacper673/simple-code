import * as fs from "fs";
import * as path from "path";
import type { IncludeHost } from "./context";

/**
 * Finds `#include "..."` files on disk: next to the including file first, then in
 * each of `includePaths`. `overlay` can supply text that is newer than the file on
 * disk (an unsaved editor buffer).
 */
export function fsIncludeHost(includePaths: string[] = [], overlay?: (file: string) => string | undefined): IncludeHost {
  return {
    resolve(include, fromFile) {
      for (const dir of [path.dirname(fromFile), ...includePaths]) {
        const candidate = path.resolve(dir, include);
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch {
          // not here; try the next directory
        }
      }
      return undefined;
    },
    read(file) {
      const live = overlay?.(file);
      if (live !== undefined) return live;
      try {
        return fs.readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
  };
}
