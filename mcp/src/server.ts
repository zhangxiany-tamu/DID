// ============================================================================
// did-mcp — MCP Server
// ============================================================================
// Exposes the DID workflow tools to Claude Code (or any MCP client) over
// stdio: session/ping, Step 1 loading/checking/profiling/recoding/rollout,
// Step 2 TWFE diagnostics, Step 3 estimators/comparison/event-study
// extraction, Step 4 power, Step 5 sensitivity, and plotting/DRDID/reports.
// Each tool is one registry entry in src/tools; this file wires the registry
// to the MCP SDK and owns the server's lifetime. See mcp/README.md.

// The low-level Server (not McpServer) keeps every failure, including
// argument-validation errors, in the JSON-string envelope that scripts and
// the workflow parse.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { randomBytes } from "node:crypto";
import type { ServerConfig } from "./config.js";
import { recordCalls } from "./engine/callRecorder.js";
import { createSessionStore } from "./engine/session.js";
import { WorkerPool, type WorkerPoolConfig } from "./engine/workerPool.js";
import { installShutdownHandlers } from "./shutdown.js";
import { DID_TOOLS } from "./tools/index.js";
import { createToolRegistry } from "./tools/registry.js";
import { SERVER_NAME, readServerVersion } from "./version.js";

function poolConfig(config: ServerConfig): Partial<WorkerPoolConfig> {
  // Explicit undefined-check: 0 (recycle before every call) is valid.
  return config.recycleAfterCalls === undefined
    ? { rPath: config.rPath }
    : { rPath: config.rPath, recycleAfterCalls: config.recycleAfterCalls };
}

export async function createDidMcpServer(
  config: ServerConfig,
): Promise<{ server: Server; cleanup: () => Promise<void> }> {
  // Built first so an invalid timeout variable or a missing package.json
  // fails before R starts.
  const registry = createToolRegistry(DID_TOOLS, config.env);
  const version = readServerVersion();
  const store = createSessionStore("s_" + randomBytes(6).toString("hex"));
  const pool = new WorkerPool(store, poolConfig(config));
  await pool.start();
  // Every R call a tool makes goes through the recorder (see did_export_replay).
  const recordingPool = recordCalls(store, pool);

  const server = new Server(
    { name: SERVER_NAME, version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...registry.list()],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    registry.call(request.params.name, request.params.arguments, { store, pool: recordingPool }),
  );

  return { server, cleanup: () => pool.stop() };
}

export async function startServer(config: ServerConfig): Promise<void> {
  const { server, cleanup } = await createDidMcpServer(config);
  await server.connect(new StdioServerTransport());
  installShutdownHandlers({
    cleanup: async () => {
      await cleanup();
      await server.close();
    },
  });
}
