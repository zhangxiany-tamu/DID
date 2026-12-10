// Offline check that every argument the MCP validation scripts send is one
// the server declares in mcp/src/tools/*.ts (the server rejects unknown
// arguments, so a stale name would fail a heavy audit hours in).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { prepareDidExampleDatasets } from "./did-examples-lib.mjs";
import { writeSyntheticExamples } from "./fixtures/did-examples-synthetic.mjs";
import { listedInputSchema, literalToolCalls, readToolSchemas } from "./fixtures/mcp-tool-schemas.mjs";
import { AUDIT_TOOLS, plannedToolCalls, preflightProblems } from "../mcp/scripts/lib/audit-steps.mjs";

const SCRIPT_DIRS = ["../mcp/scripts/", "../mcp/scripts/lib/"].map((d) => fileURLToPath(new URL(d, import.meta.url)));
const schemas = readToolSchemas();

test("the schema reader finds every audited tool in mcp/src/tools", () => {
  assert.deepEqual([...schemas.keys()].sort(), [...AUDIT_TOOLS].sort());
  assert.ok(schemas.get("did_estimate").declared.includes("panel_id"));
  assert.deepEqual(schemas.get("did_estimate").required, ["panel_id", "estimator"]);
});

test("renamed and removed arguments stay out of the server schemas (review D3)", () => {
  const power = schemas.get("did_power_analysis").declared;
  assert.ok(power.includes("target_powers") && !power.includes("target_power") && !power.includes("alpha"));
  assert.ok(schemas.get("did_estimate").declared.includes("base_period"));
  assert.ok(["target", "l_vec"].every((a) => schemas.get("did_honest_sensitivity").declared.includes(a)));
});

test("every call the MCP audits plan for every dataset matches the declared arguments", () => {
  const root = mkdtempSync(join(tmpdir(), "did-args-"));
  try {
    writeSyntheticExamples(join(root, "examples"));
    const prepared = prepareDidExampleDatasets({ examplesDir: join(root, "examples"), tmpDir: join(root, "t") });
    const listed = new Map([...schemas].map(([name, s]) => [name, listedInputSchema(s)]));
    for (const dataset of prepared) {
      assert.deepEqual(preflightProblems(dataset, listed), [], dataset.name);
      assert.ok(plannedToolCalls(dataset).length >= AUDIT_TOOLS.length + 4);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("literal callTool arguments in the smoke and audit scripts are all declared", () => {
  const files = SCRIPT_DIRS.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith(".mjs")).map((f) => join(dir, f)));
  const calls = files.flatMap((file) => literalToolCalls(readFileSync(file, "utf8")).map((c) => ({ file, ...c })));
  assert.ok(calls.length >= 20, `expected the smoke scripts' literal calls, found ${calls.length}`);
  assert.ok(calls.some((c) => c.unvalidated), "the edge-case smoke keeps one deliberate undeclared argument");
  for (const { file, tool, keys } of calls.filter((c) => !c.unvalidated)) {
    const declared = schemas.get(tool)?.declared;
    assert.ok(declared, `${file}: unknown tool ${tool}`);
    const unknown = keys.filter((k) => !declared.includes(k));
    assert.deepEqual(unknown, [], `${file}: ${tool} sends undeclared ${unknown.join(", ")}`);
  }
});
