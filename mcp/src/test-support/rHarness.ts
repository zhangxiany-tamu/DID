// ============================================================================
// Test support: real R workers (base R + jsonlite only)
// ============================================================================
// Tests that need R run unless DID_MCP_SKIP_R_TESTS=1 is set; a missing R
// then fails loudly instead of being skipped by accident. A suite that also
// needs estimation packages skips, naming them, where R cannot load them
// (missingRPackages).

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const R_PATH = process.env.R_PATH?.trim() || "Rscript";
export const SKIP_R_TESTS = process.env.DID_MCP_SKIP_R_TESTS === "1";
/** Generous per-test budget for tests that spawn R processes. */
export const R_TEST_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 50;
const MISSING_MARK = "MISSING:";
/** Set in CI's R job, which installs every package: there a missing one is a failure. */
export const REQUIRE_R_PACKAGES = process.env.DID_MCP_REQUIRE_R_PACKAGES === "1";

/**
 * The packages in `packages` that R cannot load. A suite that runs estimators
 * needs more than jsonlite, and CI's Node jobs install only jsonlite, so such a
 * suite skips where its packages are missing and names them. With `required`
 * (default: DID_MCP_REQUIRE_R_PACKAGES=1) a missing package throws instead, so
 * a broken install cannot pass as a skip. A missing R still fails loudly: the
 * check itself runs R.
 */
export function missingRPackages(
  packages: readonly string[],
  { required = REQUIRE_R_PACKAGES }: { readonly required?: boolean } = {},
): string[] {
  if (SKIP_R_TESTS) return [];
  const names = packages.map((name) => JSON.stringify(name)).join(", ");
  // paste0() with no missing package would still return the bare mark, so cat only a non-empty set.
  const script = `p <- c(${names}); m <- p[!vapply(p, requireNamespace, NA, quietly = TRUE)]; ` +
    `if (length(m) > 0L) cat(paste0("${MISSING_MARK}", m), sep = "\\n")`;
  const output = execFileSync(R_PATH, ["-e", script], { encoding: "utf-8", timeout: R_TEST_TIMEOUT_MS });
  const missing = output.split("\n")
    .filter((line) => line.startsWith(MISSING_MARK))
    .map((line) => line.slice(MISSING_MARK.length).trim())
    .filter((name) => name.length > 0);
  if (required && missing.length > 0) {
    throw new Error(`R cannot load ${missing.join(", ")}, which this run requires ` +
      "(DID_MCP_REQUIRE_R_PACKAGES=1 turns a skip into this failure).");
  }
  return missing;
}

/**
 * Wraps bridge.R with two test methods: test_sleep (params: seconds) for
 * timeout and queueing tests, and test_write_output (params: kind, name),
 * which writes a file where plots and reports go. RWorker sets
 * DID_MCP_BRIDGE_DIR to bridge.R's directory, so the wrapper can live anywhere.
 */
const SLEEP_BRIDGE_SOURCE = `
source(file.path(Sys.getenv("DID_MCP_BRIDGE_DIR"), "bridge.R"))
base_route_method <- route_method
route_method <- function(id, method, params) {
  if (identical(method, "test_sleep")) {
    Sys.sleep(as.numeric(params$seconds))
    return(list(id = id, result = list(slept = params$seconds, pid = Sys.getpid())))
  }
  if (identical(method, "test_write_output")) {
    path <- file.path(did_output_dir(params$kind), params$name)
    writeLines("test output", path)
    return(list(id = id, result = list(path = path)))
  }
  base_route_method(id, method, params)
}
run_bridge_loop()
`;

export type ScratchDir = { readonly path: string; remove(): void };

export function scratchDir(prefix: string): ScratchDir {
  const path = mkdtempSync(join(tmpdir(), `did-mcp-${prefix}-`));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

export function writeSleepBridge(dir: string): string {
  const path = join(dir, "sleep_bridge.R");
  writeFileSync(path, SLEEP_BRIDGE_SOURCE);
  return path;
}

/** A 2-unit, 3-period panel with character unit ids. */
export function writeTinyPanel(dir: string): string {
  const path = join(dir, "tiny.csv");
  writeFileSync(path, "id,year,g,y\na,2001,0,1.5\na,2002,0,1.7\na,2003,0,1.6\nb,2001,2002,2.1\nb,2002,2002,2.9\nb,2003,2002,3.2\n");
  return path;
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Polls `condition` until it holds; throws after `timeoutMs`. */
export async function waitFor(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}
