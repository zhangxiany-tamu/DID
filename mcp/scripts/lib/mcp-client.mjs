// Shared stdio JSON-RPC client for the did-mcp smoke tests and audits.
//
// - Spawns `node <server>` and speaks newline-delimited JSON-RPC 2.0.
// - Rejects every pending request as soon as the server exits or fails to
//   start, with the exit code/signal and the tail of the server's stderr.
// - Checks tool arguments against the schemas the server advertises in
//   tools/list, so a misspelled or removed argument fails before the call.
// - Reads results the server saved to disk because they were too large to
//   return inline (`{ _persisted: true, filepath }`).
//
// ## Contents
// - [Errors](#errors)
// - [Argument checks](#argument-checks)
// - [Client](#client)

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

export const DEFAULT_REQUEST_TIMEOUT_MS = 240_000;
export const PROTOCOL_VERSION = "2024-11-05";
const CLOSE_GRACE_MS = 5_000;
// After "exit", stdout may still hold responses; "close" normally follows.
const EXIT_DRAIN_MS = 1_000;
const STDERR_TAIL_CHARS = 20_000;
const PROTOCOL_ERROR_LIMIT = 20;

// ## Errors

export class McpClientError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = new.target.name;
    this.details = details;
  }
}
export class McpServerExitError extends McpClientError {}
export class McpTimeoutError extends McpClientError {}
export class McpRpcError extends McpClientError {}
export class McpToolError extends McpClientError {}
export class McpArgumentError extends McpClientError {}

// ## Argument checks

// Returns human-readable problems with `args` under a JSON Schema object.
export function argumentProblems(schema, args = {}) {
  if (!schema || typeof schema !== "object") return [];
  const declared = Object.keys(schema.properties ?? {});
  const given = Object.keys(args).filter((key) => args[key] !== undefined);
  const unknown = given.filter((key) => !declared.includes(key));
  const missing = (schema.required ?? []).filter((key) => !given.includes(key));
  return [
    ...unknown.map((key) => `unknown argument '${key}' (declared: ${declared.join(", ") || "none"})`),
    ...missing.map((key) => `missing required argument '${key}'`),
  ];
}

function parseJson(name, text, result) {
  try {
    return JSON.parse(text);
  } catch {
    throw new McpClientError(`${name} returned non-JSON content: ${String(text).slice(0, 200)}`,
      { tool: name, result });
  }
}

function readPersisted(name, payload) {
  if (payload?._persisted !== true || typeof payload.filepath !== "string") return payload;
  try {
    return JSON.parse(readFileSync(payload.filepath, "utf8"));
  } catch (error) {
    throw new McpClientError(`${name}: cannot read persisted result ${payload.filepath}: ${error.message}`,
      { tool: name, payload });
  }
}

// Error envelopes are JSON ({ error: true, message }); keep plain text as is.
function toolErrorMessage(name, text) {
  if (!text) return `${name} returned isError`;
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.message === "string" ? parsed.message : text;
  } catch {
    return text;
  }
}

function describeExit(exit) {
  if (exit.error) return `failed to start: ${exit.error.message}`;
  return `exited with code ${exit.code ?? "null"}${exit.signal ? ` (signal ${exit.signal})` : ""}`;
}

// ## Client

export class McpClient {
  #options;
  #proc = null;
  #buffer = "";
  #pending = new Map();
  #nextId = 1;
  #stderr = "";
  #exit = null;
  #toolSchemas = null;
  #protocolErrors = [];

  constructor({ serverPath, name = "did-mcp-client", env = {}, nodePath = process.execPath,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, echoStderr = false, validateArguments = true } = {}) {
    if (!serverPath) throw new McpClientError("McpClient needs serverPath");
    this.#options = { serverPath, name, env, nodePath, requestTimeoutMs, echoStderr, validateArguments };
  }

  get exited() { return this.#exit; }
  // Tool name -> inputSchema, as of the last listTools().
  get toolSchemas() { return new Map(this.#toolSchemas ?? []); }
  get protocolErrors() { return [...this.#protocolErrors]; }
  stderrTail(chars = 2_000) { return this.#stderr.slice(-chars); }

  async start() {
    const { serverPath, nodePath, env, name } = this.#options;
    this.#proc = spawn(nodePath, [serverPath], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, R_PATH: process.env.R_PATH || "Rscript", ...env },
    });
    this.#proc.on("error", (error) => this.#onExit({ error }));
    this.#proc.on("exit", (code, signal) => this.#onExit({ code, signal }));
    this.#proc.on("close", () => this.#rejectAll());
    this.#proc.stdin.on("error", () => {}); // EPIPE after exit is reported via #onExit.
    this.#proc.stdout.setEncoding("utf8");
    this.#proc.stdout.on("data", (chunk) => this.#onStdout(chunk));
    this.#proc.stderr.setEncoding("utf8");
    this.#proc.stderr.on("data", (chunk) => this.#onStderr(chunk));
    const init = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name, version: "0.0.0" },
    });
    this.notify("notifications/initialized", {});
    return init;
  }

  request(method, params = {}, { timeoutMs = this.#options.requestTimeoutMs } = {}) {
    if (this.#exit) return Promise.reject(this.#exitError(method));
    if (!this.#proc) return Promise.reject(new McpClientError(`call start() before ${method}`));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new McpTimeoutError(`timeout after ${timeoutMs} ms waiting for ${method}`, { method }));
      }, timeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params = {}) {
    if (!this.#exit && this.#proc) this.#write({ jsonrpc: "2.0", method, params });
  }

  async listTools() {
    const listed = await this.request("tools/list", {});
    const tools = Array.isArray(listed?.tools) ? listed.tools : [];
    this.#toolSchemas = new Map(tools.map((tool) => [tool.name, tool.inputSchema ?? null]));
    return tools.map((tool) => tool.name);
  }

  // Raw tools/call result (including isError results) after argument checks.
  async callToolRaw(name, args = {}, { timeoutMs, validate = this.#options.validateArguments } = {}) {
    if (validate) await this.#checkArguments(name, args);
    return this.request("tools/call", { name, arguments: args }, { timeoutMs });
  }

  // Parsed tool payload; a tool-level error becomes McpToolError.
  async callTool(name, args = {}, options = {}) {
    const result = await this.callToolRaw(name, args, options);
    const text = result?.content?.[0]?.text;
    if (result?.isError) {
      throw new McpToolError(toolErrorMessage(name, text), { tool: name, result });
    }
    if (result?.structuredContent && typeof result.structuredContent === "object") {
      return result.structuredContent;
    }
    return readPersisted(name, parseJson(name, text, result));
  }

  async close() {
    if (!this.#proc || this.#exit) return;
    const exited = new Promise((resolve) => this.#proc.once("exit", resolve));
    this.#proc.stdin.end();
    this.#proc.kill("SIGTERM");
    const graceful = await Promise.race([exited.then(() => true),
      new Promise((resolve) => setTimeout(resolve, CLOSE_GRACE_MS, false))]);
    if (!graceful && !this.#exit) {
      this.#proc.kill("SIGKILL");
      await exited;
    }
    this.#rejectAll(new McpClientError("client closed"));
  }

  async #checkArguments(name, args) {
    if (!this.#toolSchemas) await this.listTools();
    if (!this.#toolSchemas.has(name)) {
      throw new McpArgumentError(`tool '${name}' is not listed by the server`, { tool: name });
    }
    const problems = argumentProblems(this.#toolSchemas.get(name), args);
    if (problems.length > 0) {
      throw new McpArgumentError(`${name}: ${problems.join("; ")}`, { tool: name, problems });
    }
  }

  #write(message) {
    this.#proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #onStdout(chunk) {
    this.#buffer += chunk;
    let idx = this.#buffer.indexOf("\n");
    while (idx !== -1) {
      const line = this.#buffer.slice(0, idx).trim();
      this.#buffer = this.#buffer.slice(idx + 1);
      if (line) this.#onLine(line);
      idx = this.#buffer.indexOf("\n");
    }
  }

  #onLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.#protocolErrors = [...this.#protocolErrors, line.slice(0, 500)].slice(-PROTOCOL_ERROR_LIMIT);
      return;
    }
    const entry = this.#pending.get(message.id);
    if (!entry) return;
    this.#pending.delete(message.id);
    clearTimeout(entry.timer);
    if (message.error) {
      entry.reject(new McpRpcError(message.error.message || `${entry.method} failed`,
        { method: entry.method, error: message.error }));
    } else {
      entry.resolve(message.result);
    }
  }

  #onStderr(chunk) {
    this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL_CHARS);
    if (this.#options.echoStderr) process.stderr.write(chunk);
  }

  #onExit(exit) {
    if (this.#exit) return;
    this.#exit = exit;
    setTimeout(() => this.#rejectAll(), exit.error ? 0 : EXIT_DRAIN_MS).unref();
  }

  #exitError(method) {
    const tail = this.stderrTail().trim();
    return new McpServerExitError(
      `MCP server ${describeExit(this.#exit ?? {})} before ${method} completed` +
        (tail ? `; stderr tail: ${tail}` : ""),
      { method, exit: this.#exit });
  }

  #rejectAll(error = null) {
    for (const [id, entry] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error ?? this.#exitError(entry.method));
    }
  }
}

export async function startMcpClient(options) {
  const client = new McpClient(options);
  try {
    await client.start();
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}
