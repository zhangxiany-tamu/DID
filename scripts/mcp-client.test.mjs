import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  McpArgumentError,
  McpServerExitError,
  McpTimeoutError,
  McpToolError,
  argumentProblems,
  startMcpClient,
} from "../mcp/scripts/lib/mcp-client.mjs";

// ## Contents
// - [Argument checks](#argument-checks)
// - [Calls against the fake server](#calls-against-the-fake-server)
// - [Server exit and timeouts](#server-exit-and-timeouts)

const FAKE_SERVER = fileURLToPath(new URL("./fixtures/fake-mcp-server.mjs", import.meta.url));

async function withClient(mode, fn, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-client-"));
  const log = join(dir, "calls.jsonl");
  const env = { FAKE_MCP_MODE: mode, FAKE_MCP_CALL_LOG: log, FAKE_MCP_OUT_DIR: dir };
  const client = await startMcpClient({ serverPath: FAKE_SERVER, env, ...options });
  const calls = () => {
    try {
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  try {
    return await fn(client, calls);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ## Argument checks

test("argumentProblems names unknown and missing arguments", () => {
  const schema = { type: "object", properties: { event_study_id: {}, target_powers: {} }, required: ["event_study_id"] };
  assert.deepEqual(argumentProblems(schema, { event_study_id: "e", target_powers: [0.8] }), []);
  assert.deepEqual(argumentProblems(schema, { event_study_id: "e", target_power: [0.8] }),
    ["unknown argument 'target_power' (declared: event_study_id, target_powers)"]);
  assert.deepEqual(argumentProblems(schema, { target_powers: [0.8], alpha: 0.05 }), [
    "unknown argument 'alpha' (declared: event_study_id, target_powers)",
    "missing required argument 'event_study_id'",
  ]);
  assert.deepEqual(argumentProblems(schema, { event_study_id: "e", target_powers: undefined }), []);
});

// ## Calls against the fake server

test("tool calls return parsed payloads and persisted results are read from disk", async () => {
  await withClient("persist-on=did_ping", async (client) => {
    const tools = await client.listTools();
    assert.equal(tools.length, 16);
    assert.deepEqual(await client.callTool("did_ping", { echo: "hi" }), { pong: true, echo: "hi" });
    const status = await client.callTool("did_session", { action: "status" });
    assert.equal(status.pool.activeWorkerId, "worker_1");
  });
});

test("arguments the server does not declare are rejected before the call is sent", async () => {
  await withClient("", async (client, calls) => {
    await assert.rejects(client.callTool("did_power_analysis", { event_study_id: "e", target_power: [0.8] }),
      (error) => error instanceof McpArgumentError && /unknown argument 'target_power'/.test(error.message));
    await assert.rejects(client.callTool("did_power_analysis", { event_study_id: "e", alpha: 0.05 }),
      McpArgumentError);
    await assert.rejects(client.callTool("did_estimate", { estimator: "cs" }),
      /missing required argument 'panel_id'/);
    await assert.rejects(client.callTool("did_nonexistent", {}), /not listed by the server/);
    assert.deepEqual(calls(), []);
    // Unvalidated calls reach the server, which rejects them itself.
    await assert.rejects(client.callTool("did_power_analysis", { event_study_id: "e", alpha: 0.05 },
      { validate: false }), (error) => error instanceof McpToolError && /Invalid arguments/.test(error.message));
  });
});

test("tool errors surface the message from the error envelope", async () => {
  await withClient("error-on=did_check_panel", async (client) => {
    await assert.rejects(client.callTool("did_check_panel", { panel_id: "panel_1" }),
      (error) => error instanceof McpToolError && error.message === "did_check_panel failed: forced");
  });
});

// ## Server exit and timeouts

test("a server crash rejects the pending call and every later call with the exit status", async () => {
  await withClient("crash-on=did_estimate", async (client) => {
    await client.callTool("did_ping", {});
    const started = Date.now();
    await assert.rejects(client.callTool("did_estimate", { panel_id: "panel_1", estimator: "cs" }),
      (error) => error instanceof McpServerExitError && /code 3/.test(error.message) &&
        /crash-on did_estimate/.test(error.message));
    assert.ok(Date.now() - started < 5_000, "rejected promptly, not by timeout");
    assert.equal(client.exited.code, 3);
    await assert.rejects(client.callTool("did_ping", {}), McpServerExitError);
  });
});

test("a server that dies during startup fails start() with its exit code", async () => {
  await assert.rejects(startMcpClient({ serverPath: FAKE_SERVER, env: { FAKE_MCP_MODE: "crash-at-start" } }),
    (error) => error instanceof McpServerExitError && /code 4/.test(error.message) &&
      /crash-at-start/.test(error.message));
});

test("a missing server script fails start() instead of hanging", async () => {
  await assert.rejects(startMcpClient({ serverPath: join(tmpdir(), "no-such-server.mjs") }), McpServerExitError);
});

test("a request with no answer times out", async () => {
  await withClient("silent-on=tools/list", async (client) => {
    await assert.rejects(client.request("tools/list", {}, { timeoutMs: 200 }), McpTimeoutError);
  });
});
