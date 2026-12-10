// ============================================================================
// did_export_replay: argument rules, bundle contents and privacy (no R)
// ============================================================================
// A fake pool answers every call; the recorder logs them as in the server.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordCalls } from "../engine/callRecorder.js";
import { createSessionStore } from "../engine/session.js";
import { DID_TOOLS } from "../tools/index.js";
import { createToolRegistry } from "../tools/registry.js";
import { fakePool } from "../test-support/fakePool.js";
import { type ScratchDir, scratchDir } from "../test-support/rHarness.js";
import type { DidToolResult, RpcMethod, RpcResponse } from "../types.js";

const registry = createToolRegistry(DID_TOOLS, {});
const R_DIR = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), "r");
const LEAKY_LIBRARY = "/Users/secret-person/Library/R/4.5/library";

function ping(): RpcResponse {
  return {
    id: 1,
    result: {
      pong: true,
      r_version: "4.5.2",
      r_platform: "aarch64-apple-darwin24.4.0",
      jsonlite_version: "1.8.9",
      package_provenance: {
        packages: [
          { name: "did", installed: true, version: "2.3.0", loadedVersion: "2.3.0", remoteSha: null, library: LEAKY_LIBRARY, path: `${LEAKY_LIBRARY}/did` },
          { name: "synthdid", installed: false },
        ],
      },
    },
  };
}

type Setup = ReturnType<typeof setup>;

function setup(scratch: ScratchDir) {
  const store = createSessionStore("s_export");
  const inner = fakePool(store, (method: RpcMethod, params: Record<string, unknown>): RpcResponse => {
    if (method === "ping") return ping();
    if (method === "load_panel") {
      return { id: 1, result: { handle: "panel_1", path: params.path, summary: `loaded ${String(params.path)}` },
        objectsCreated: [{ id: "panel_1", type: "panel", rClass: "data.frame", summary: "p", sizeBytes: 1,
          schema: { id_var: "id", time_var: "year", treat_timing_var: "g", outcome_var: "y" } }] };
    }
    return { id: 1, result: { handle: "estimate_1", metadata: { seed_used: 20260101 }, overall: { att: -0.0399 } },
      objectsCreated: [{ id: "estimate_1", type: "estimate", rClass: "MP", summary: "e", sizeBytes: 1 }] };
  });
  const outputDir = join(scratch.path, "outputs");
  const withStatus = { call: inner.call, getStatus: () => ({ ...inner.getStatus(), outputDir }) };
  const pool = recordCalls(store, withStatus);
  const call = (name: string, args: unknown): Promise<DidToolResult> => registry.call(name, args, { store, pool });
  return { store, pool, call, outputDir };
}

async function analyse(s: Setup, csv: string): Promise<void> {
  await s.call("did_load_panel", { path: csv, id_var: "id", time_var: "year", treat_timing_var: "g", outcome_var: "y" });
  await s.call("did_estimate", { panel_id: "panel_1", estimator: "cs" });
}

function body(result: DidToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

function allFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("did_export_replay", () => {
  let scratch: ScratchDir;
  let csv: string;
  let target: string;

  beforeEach(() => {
    scratch = scratchDir("export");
    csv = join(scratch.path, "panel.csv");
    writeFileSync(csv, "id,year,g,y\n1,2001,0,1.5\n");
    target = join(scratch.path, "bundle");
  });
  afterEach(() => scratch.remove());

  it("validates its arguments strictly", async () => {
    const s = setup(scratch);
    const relative = await s.call("did_export_replay", { dir: "relative/path" });
    expect(relative.isError).toBe(true);
    expect(body(relative).message).toContain("absolute");
    const unknown = await s.call("did_export_replay", { dir: target, includeData: true });
    expect(body(unknown)).toMatchObject({ invalid_arguments: true });
    const wrongType = await s.call("did_export_replay", { dir: target, overwrite: "yes" });
    expect(wrongType.isError).toBe(true);
  });

  it("refuses to export a session with no successful R call", async () => {
    const s = setup(scratch);
    const result = await s.call("did_export_replay", { dir: target });
    expect(result.isError).toBe(true);
    expect(body(result).message).toContain("Nothing to export");
    expect(existsSync(target)).toBe(false);
  });

  it("writes the bundle and reports the folder, the step count and the files", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    const result = await s.call("did_export_replay", { dir: target });
    expect(result.isError).toBeFalsy();
    const out = body(result);
    expect(out).toMatchObject({ dir: target, steps: 2, include_data: false });
    const files = out.files as string[];
    for (const name of ["analysis.R", "calls.json", "inputs.json", "environment.json", "README.md", "replay.json",
      "specifications.md", "R/bridge.R", "R/replay_runner.R", "R/step3_robustness.R",
      "expected/step_001_load_panel.json", "expected/step_002_estimate.json"]) {
      expect(files).toContain(name);
      expect(existsSync(join(target, name))).toBe(true);
    }
    expect(existsSync(join(target, "data"))).toBe(false);
    const log = readFileSync(join(target, "specifications.md"), "utf-8");
    expect(log).toContain("1 specification(s), 1 with an estimate");
    expect(log).toContain("| 2 | did_estimate | cs | outcome_var=y; base_period=universal; panel_id=panel_1 | -0.0399 |");
  });

  it("copies every R module the bridge sources, and not the installer", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    await s.call("did_export_replay", { dir: target });
    const bridge = readFileSync(join(R_DIR, "bridge.R"), "utf-8");
    const modules = [...bridge.slice(bridge.indexOf("for (module in c(")).split("))")[0].matchAll(/"([\w]+\.R)"/g)].map((m) => m[1]);
    expect(modules.length).toBeGreaterThan(10);
    for (const module of modules) expect(existsSync(join(target, "R", module))).toBe(true);
    expect(existsSync(join(target, "R", "install_packages.R"))).toBe(false);
  });

  it("writes one commented block per step with the exact params and an explicit seed", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    await s.call("did_export_replay", { dir: target });
    const script = readFileSync(join(target, "analysis.R"), "utf-8");
    expect(script).toContain('# ---- Step 1 of 2: did_load_panel (RPC "load_panel") -> panel_1');
    expect(script).toContain('# ---- Step 2 of 2: did_estimate (RPC "estimate") -> estimate_1');
    expect(script).toContain('"path": "panel.csv"');
    expect(script).toContain('input_params = c("path")');
    expect(script).toContain("DID_MCP_BRIDGE_DIR");
    expect(script).toContain("replay_finish(replay)");
    const calls = JSON.parse(readFileSync(join(target, "calls.json"), "utf-8")) as Record<string, unknown>[];
    expect(calls.map((c) => c.tool)).toEqual(["did_load_panel", "did_estimate"]);
    expect(calls[1].params).toMatchObject({ panel_id: "panel_1", estimator: "cs", handle_id: "estimate_1", seed: 20260101 });
    expect(calls[1].seed_made_explicit).toBe(20260101);
    expect(calls[0].seed_made_explicit).toBeUndefined();
  });

  it("records input checksums and the environment without local paths", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    await s.call("did_export_replay", { dir: target });
    const inputs = JSON.parse(readFileSync(join(target, "inputs.json"), "utf-8")) as Record<string, unknown>[];
    expect(inputs).toEqual([{ file: "panel.csv", size_bytes: 25, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    const env = JSON.parse(readFileSync(join(target, "environment.json"), "utf-8")) as Record<string, unknown>;
    const version = (JSON.parse(readFileSync(join(R_DIR, "..", "package.json"), "utf-8")) as { version: string }).version;
    expect(env).toMatchObject({ did_mcp_version: version, r_version: "4.5.2", platform: "aarch64-apple-darwin24.4.0" });
    expect(env.packages).toEqual([{ name: "did", version: "2.3.0", remote_sha: null, loaded: true }]);
  });

  it("stores no absolute local path anywhere in the bundle", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    await s.call("did_export_replay", { dir: target, include_data: true });
    const forbidden = [scratch.path, LEAKY_LIBRARY, homedir()];
    for (const file of allFiles(target).filter((f) => !f.endsWith("panel.csv"))) {
      const text = readFileSync(file, "utf-8");
      for (const needle of forbidden) expect(text, `${file} contains ${needle}`).not.toContain(needle);
    }
    const expected = readFileSync(join(target, "expected", "step_001_load_panel.json"), "utf-8");
    expect(JSON.parse(expected)).toMatchObject({ path: "panel.csv", summary: "loaded panel.csv" });
  });

  it("copies the data only with include_data, and refuses a file that changed since loading", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    const withData = await s.call("did_export_replay", { dir: target, include_data: true });
    expect(body(withData).files).toContain("data/panel.csv");
    expect(readFileSync(join(target, "data", "panel.csv"), "utf-8")).toBe("id,year,g,y\n1,2001,0,1.5\n");

    writeFileSync(csv, "id,year,g,y\n1,2001,0,9.9\n");
    const changed = await s.call("did_export_replay", { dir: join(scratch.path, "other"), include_data: true });
    expect(changed.isError).toBe(true);
    expect(body(changed).message).toContain("changed after it was loaded");
    expect(existsSync(join(scratch.path, "other"))).toBe(false);
  });

  it("defaults to a replay/ folder in the session output directory", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    const out = body(await s.call("did_export_replay", {}));
    expect(out.dir).toBe(join(s.outputDir, "replay"));
    expect(existsSync(join(s.outputDir, "replay", "analysis.R"))).toBe(true);
  });

  it("refuses a non-empty folder unless overwrite is set and a previous replay marker exists", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    mkdirSync(target);
    writeFileSync(join(target, "notes.txt"), "mine");
    const plain = await s.call("did_export_replay", { dir: target });
    expect(body(plain).message).toContain("not empty");
    const noMarker = await s.call("did_export_replay", { dir: target, overwrite: true });
    expect(body(noMarker).message).toContain("replay.json");
    expect(readFileSync(join(target, "notes.txt"), "utf-8")).toBe("mine");
    expect(existsSync(join(target, "analysis.R"))).toBe(false);

    const empty = join(scratch.path, "empty");
    mkdirSync(empty);
    expect((await s.call("did_export_replay", { dir: empty })).isError).toBeFalsy();
  });

  it("replaces a previous replay on overwrite and removes only the files exports and replay runs write", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    await s.call("did_export_replay", { dir: target });
    const marker = JSON.parse(readFileSync(join(target, "replay.json"), "utf-8"));
    expect(marker.r_files).toContain("R/bridge.R");
    mkdirSync(join(target, "data"));
    mkdirSync(join(target, "results"));
    const mine: Record<string, string> = {
      "data/panel.csv": "keep me",
      "notes.txt": "mine",
      "expected/notes.json": "{}",
      "R/my_helpers.R": "f <- function() 1",
      "results/summary.txt": "mine",
    };
    for (const [file, text] of Object.entries(mine)) writeFileSync(join(target, file), text);
    writeFileSync(join(target, "expected", "step_009_estimate.json"), "{}");
    writeFileSync(join(target, "results", "step_001_load_panel.json"), "{}");

    const again = await s.call("did_export_replay", { dir: target });
    expect(body(again).message).toContain("not empty");
    const result = await s.call("did_export_replay", { dir: target, overwrite: true });
    expect(result.isError).toBeFalsy();
    for (const [file, text] of Object.entries(mine)) expect(readFileSync(join(target, file), "utf-8")).toBe(text);
    expect(existsSync(join(target, "expected", "step_009_estimate.json"))).toBe(false);
    expect(existsSync(join(target, "results", "step_001_load_panel.json"))).toBe(false);
    expect(existsSync(join(target, "R", "bridge.R"))).toBe(true);
    expect(existsSync(join(target, "expected", "step_002_estimate.json"))).toBe(true);
  });

  it("refuses to overwrite a folder whose replay.json is not a did-mcp replay", async () => {
    const s = setup(scratch);
    await analyse(s, csv);
    mkdirSync(join(target, "R"), { recursive: true });
    writeFileSync(join(target, "R", "analysis_helpers.R"), "mine");
    for (const marker of ['{"kind": "another-tool"}', "not json"]) {
      writeFileSync(join(target, "replay.json"), marker);
      const result = await s.call("did_export_replay", { dir: target, overwrite: true });
      expect(body(result).message).toContain("replay.json");
      expect(readFileSync(join(target, "R", "analysis_helpers.R"), "utf-8")).toBe("mine");
      expect(readFileSync(join(target, "replay.json"), "utf-8")).toBe(marker);
    }
  });

  it("refuses two different input files with the same name", async () => {
    const s = setup(scratch);
    const other = join(scratch.path, "sub");
    mkdirSync(other);
    writeFileSync(join(other, "panel.csv"), "different");
    await analyse(s, csv);
    await s.call("did_load_panel", { path: join(other, "panel.csv"), id_var: "id", time_var: "year", treat_timing_var: "g" });
    const result = await s.call("did_export_replay", { dir: target });
    expect(result.isError).toBe(true);
    expect(body(result).message).toContain("both named 'panel.csv'");
  });

  it("refuses a step whose input could not be hashed", async () => {
    const s = setup(scratch);
    await s.call("did_load_panel", { path: join(scratch.path, "gone.csv"), id_var: "id", time_var: "year", treat_timing_var: "g" });
    const result = await s.call("did_export_replay", { dir: target });
    expect(result.isError).toBe(true);
    expect(body(result).message).toContain("step 1");
  });
});
