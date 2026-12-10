// ============================================================================
// End to end over stdio: a real server process with real R workers
// ============================================================================
// Speaks raw JSON-RPC lines (the SDK client would SIGTERM the server on close,
// which is not what MCP clients that just close stdin do).

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { R_PATH, R_TEST_TIMEOUT_MS, SKIP_R_TESTS, isPidAlive, waitFor } from "./test-support/rHarness.js";

const MCP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGE_VERSION = (JSON.parse(readFileSync(join(MCP_DIR, "package.json"), "utf-8")) as { version: string }).version;
/** "Within a few seconds" of stdin closing. */
const SHUTDOWN_BUDGET_MS = 5_000;

type JsonRpcResponse = { id: number; result?: Record<string, unknown>; error?: { message: string } };

class StdioServer {
  private nextId = 1;
  private buffer = "";
  private readonly waiting = new Map<number, (response: JsonRpcResponse) => void>();
  readonly proc: ChildProcessWithoutNullStreams;
  stderr = "";

  constructor() {
    this.proc = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
      cwd: MCP_DIR,
      env: { ...process.env, R_PATH },
    });
    this.proc.stdout.setEncoding("utf-8");
    this.proc.stdout.on("data", (chunk: string) => this.feed(chunk));
    this.proc.stderr.setEncoding("utf-8");
    this.proc.stderr.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method: string): void {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; body: Record<string, unknown> }> {
    const response = await this.request("tools/call", { name, arguments: args });
    const result = response.result as { isError?: boolean; content: { type: string; text: string }[] };
    expect(result.content[0].type).toBe("text");
    return { isError: result.isError, body: JSON.parse(result.content[0].text) as Record<string, unknown> };
  }

  private feed(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const line of lines.filter((l) => l.trim())) {
      const message = JSON.parse(line) as JsonRpcResponse;
      this.waiting.get(message.id)?.(message);
      this.waiting.delete(message.id);
    }
  }
}

describe.skipIf(SKIP_R_TESTS)("did-mcp server over stdio", () => {
  let server: StdioServer;

  beforeAll(async () => {
    server = new StdioServer();
    const init = await server.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "vitest", version: "0" },
    });
    expect(init.result?.serverInfo).toEqual({ name: "did-mcp", version: PACKAGE_VERSION });
    server.notify("notifications/initialized");
  }, R_TEST_TIMEOUT_MS);

  afterAll(() => {
    if (server.proc.exitCode === null) server.proc.kill("SIGKILL");
  });

  it("lists the 18 tools with strict schemas", async () => {
    const response = await server.request("tools/list");
    const tools = response.result?.tools as { name: string; inputSchema: { additionalProperties?: boolean } }[];
    expect(tools).toHaveLength(18);
    expect(tools.every((tool) => tool.inputSchema.additionalProperties === false)).toBe(true);
  });

  it("answers did_ping through R", async () => {
    const { isError, body } = await server.callTool("did_ping", { echo: "hi" });
    expect(isError).toBeFalsy();
    expect(body).toMatchObject({ pong: true, bridge: { pong: true, echo: "hi" } });
  }, R_TEST_TIMEOUT_MS);

  it("returns argument errors in the JSON envelope", async () => {
    const { isError, body } = await server.callTool("did_power_analysis", { event_study_id: "e", target_power: [0.8] });
    expect(isError).toBe(true);
    expect(body).toMatchObject({ error: true, invalid_arguments: true });
    expect(body.message).toContain("unknown argument 'target_power'");
  });

  it("exits and stops both R workers when stdin closes", async () => {
    const { body } = await server.callTool("did_session", { action: "status" });
    const pool = body.pool as { activePid: number; standbyPid: number };
    const pids = [pool.activePid, pool.standbyPid];
    expect(pids.every((pid) => Number.isInteger(pid) && isPidAlive(pid))).toBe(true);

    const proc = server.proc;
    proc.stdin.end();
    const started = Date.now();
    await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, SHUTDOWN_BUDGET_MS, "the server to exit");
    expect(proc.exitCode).toBe(0);
    const remainingMs = SHUTDOWN_BUDGET_MS - (Date.now() - started);
    await waitFor(() => pids.every((pid) => !isPidAlive(pid)), remainingMs, "the R workers to exit");
  }, R_TEST_TIMEOUT_MS);
});
